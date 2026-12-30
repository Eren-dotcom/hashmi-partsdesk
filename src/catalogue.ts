// ── Bundled offline catalogue (assets/catalogue.db.gz) ────────────────────────
// First launch decompresses the bundled gzip into expo-sqlite's own database
// directory (temp file -> validate -> atomic replace), then opens it
// READ-ONLY (PRAGMA query_only) and completely separate from the inventory
// DB. The catalogue is reference-only: inventory still starts empty and the
// seed behaviour is unchanged.
//
// The real catalogue.db.gz (9.5 MB -> 66 MB SQLite, 89,084 parts) is swapped
// in byte-identically before release builds (see assets/CATALOGUE-PLACEHOLDER.txt).
// A placeholder/invalid asset lands in the honest 'invalid' state below —
// inventory, billing and scanning keep working, nothing crashes.
//
// Schema is introspected at runtime (PRAGMA table_info) with column-alias
// mapping, so extra/missing optional columns never crash the app.

import * as SQLite from 'expo-sqlite';
import { Decompress } from 'fflate';
import { getSetting, setSetting } from './db';
import {
  buildFtsQuery, extractCatalogueTextFilters, extractYearRangesFromText, hasCatalogueFilters,
  canonicalOrigin, isCodeQuery, isPlaceholderImageUrl, normalizeCatalogueFilters, normalizePartCode, parseCatalogueQuery, parseYearRange, partMatchesFilters,
  rankCatalogueParts, resolveCatalogueFilters, tokenizeText,
  type AppliedCatalogueFilter, type CatalogueFilterInput, type CatalogueFilterState, type CatalogueKnownValues,
  type CataloguePart, type CompatRow, type ParsedQuery, type ScoredPart, type YearRange,
} from './semantic';

declare function require(id: string): any;
import type { LookupDraft } from './lookup';
import { CatalogueStampBuilder, type CatalogueDocFields } from './vectorSidecar';
import { availableQuickPartTypes, expandYearRanges, pruneEmpty, sortOptions, type BrowseOption } from './catalogueBrowse';
import {
  COMPAT_PAGE_SIZE, MAX_DETAIL_IMAGES, compatPageBounds, compatYearBounds, evaluateFit,
  compatYearLabel, groupCompatibility, normalizeCode, replacementVerdict, vehicleYears,
  type Capabilities, type CompatGroup, type FitCheck, type GroupedCompat,
} from './catalogueDetail';
import {
  alternateVerdict, buildCompatibilityEvidence, checkFitWithEvidence, partMatchesTypeGate, partTypeGate, relatedVerdict,
  type KnownVehicles, type PartTypeGate,
} from './catalogueEvidence';
import { clampSearchPageBounds, SEARCH_PAGE_MAX } from './searchWindow';
import {
  ADOPTED_NOTE, __resetScaleCaches, catalogueFingerprint, classifyExistingCatalogue, computeCounts,
  buildTierQueries, ensureScaleIndexes, explainQueryPlan, getCatalogueCounts, getCountsSnapshot,
  normCodeJs, normCodeSql, normNameSql, readCachedCounts, scaleIndexSpecs, tierRankMap,
  warmCatalogueCounts, whyMatchedReasons,
  type CatalogueCounts, type ScaleOption,
} from './catalogueScale';
import {
  brandSqlVariants, CANONICAL_CATEGORIES, canonicalBrand, canonicalCategory, canonicalMake, categoryQuality,
  makeSqlVariants,
  isOtherVerify, OTHER_VERIFY, topModelChips, topTypeChips, visibleCategories,
} from './catalogueTaxonomy';
export { cataloguePartToDraft } from './semantic';

// ── Status ────────────────────────────────────────────────────────────────────
export type CatalogueStage = 'idle' | 'extracting' | 'validating' | 'ready' | 'invalid' | 'error';
export interface CatalogueStatus {
  stage: CatalogueStage;
  progress: number; // 0..1 during extraction
  count: number; // live parts count when ready
  error: string;
  marker: string;
  /** v1.2.8: honest one-liner when an existing catalogue was adopted as-is
   *  (e.g. the owner injected their own merged 202k database). */
  note?: string;
}
let status: CatalogueStatus = { stage: 'idle', progress: 0, count: 0, error: '', marker: '' };
const listeners = new Set<(s: CatalogueStatus) => void>();
function setStatus(patch: Partial<CatalogueStatus>) {
  status = { ...status, ...patch };
  listeners.forEach((fn) => { try { fn(status); } catch { /* noop */ } });
}
export function subscribeCatalogue(fn: (s: CatalogueStatus) => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}
export function getCatalogueStatus(): CatalogueStatus { return status; }

// ── DB handle + schema ────────────────────────────────────────────────────────
export interface CatalogueDbLike {
  getAllAsync<T>(sql: string, params?: unknown[]): Promise<T[]>;
  getFirstAsync<T>(sql: string, params?: unknown[]): Promise<T | null>;
  execAsync(sql: string): Promise<unknown>;
}

export interface SchemaMap {
  partsCols: string[];
  col: {
    id: string | null; name: string | null; brand: string | null; category: string | null;
    type: string | null; subcategory: string | null;
    oem: string | null; partNumber: string | null; barcode: string | null;
    price: string | null; mrp: string | null; image: string | null; source: string | null;
    fitmentText: string | null; description: string | null;
    // Catalogue upgrade columns (optional — absent in older/placeholder DBs):
    yearFrom: string | null; yearTo: string | null;
  /** Exact named lookups (lookupCatalogueToken) use these directly so a hit
   *  carries year_from/year_to/fuel/hindi_alias even off the compat path. */
  yearFromCol?: string; yearToCol?: string; fuelCol?: string; hindiAliasCol?: string;
    fuel: string | null; hindiAlias: string | null;
    verifiedRank: string | null; hsn: string | null; unit: string | null;
    position: string | null;
    // v1.2.6 rich-detail columns (optional — absent in older catalogue files):
    origin: string | null; partNumberType: string | null; replacementInterval: string | null;
    otherPrice: string | null; otherSourceUrl: string | null;
    manufacturerVerified: string | null; crosscheckSource: string | null; crosscheckStatus: string | null;
    verificationStatus: string | null; notes: string | null; compatibleModelCount: string | null;
    sourceCategoryRaw: string | null; fuelApplicability: string | null; yearApplicabilityRaw: string | null;
    imagesJson: string | null;
    // Schema-ready only: present when an enrichment import adds them.
    country: string | null; weight: string | null; dimensions: string | null;
    manufacturerName: string | null; manufacturerAddress: string | null; warranty: string | null;
  };
  hasFts: boolean;
  /** Standalone-FTS id column when declared; null = external-content FTS (join on rowid). */
  ftsIdColumn?: string | null;
  vehicles: { exists: boolean; id: string | null; make: string | null; model: string | null; year: string | null; yearFrom: string | null; yearTo: string | null; engine: string | null; fuel: string | null };
  compat: { exists: boolean; part: string | null; vehicle: string | null; year: string | null; yearFrom: string | null; yearTo: string | null; confidence: string | null; fuel: string | null };
  /** Optional extra tables — a catalogue without them simply hides those
   *  sections (seller offers, price history). Nothing is ever synthesised. */
  extras: { offers: boolean; priceHistory: boolean };
  /** v1.2.8: separate image table (the merged catalogue has ~43,781 image
   *  rows). Absent in older catalogues → images come from the parts columns. */
  images: { exists: boolean; table: string | null; part: string | null; url: string | null };
}

let dbHandle: CatalogueDbLike | null = null;
let schema: SchemaMap | null = null;
/** Result of the last v1.2.8 scale-index run (diagnostics + tests). */
let lastIndexRun: Awaited<ReturnType<typeof ensureScaleIndexes>> | null = null;
export function getLastIndexRun(): Awaited<ReturnType<typeof ensureScaleIndexes>> | null { return lastIndexRun; }
let countCache: number | null = null;
let facetsCache: CatalogueFacets | null = null;
/** Vehicle-first cascade results, keyed by selection — invalidated whenever
 *  the catalogue handle changes (swap/reset) or filters change the selection. */
let browseCache: Map<string, BrowseOption[]> | null = null;

const PART_ALIASES: Record<keyof SchemaMap['col'], string[]> = {
  id: ['id', 'part_id', 'product_id', 'sku_id'],
  name: ['name', 'title', 'part_name', 'product_name', 'item_name'],
  brand: ['brand', 'manufacturer', 'mfr', 'company', 'vendor'],
  category: ['category', 'cat', 'type', 'segment', 'group', 'product_type'],
  type: ['part_type', 'type', 'item_type', 'product_type'],
  subcategory: ['subcategory', 'sub_category', 'sub_type', 'subtype'],
  oem: ['oem', 'oem_number', 'oem_no', 'oe_number', 'oe_no', 'manufacturer_part_number', 'mpn', 'oem_code'],
  partNumber: ['part_number', 'part_no', 'partno', 'number', 'sku', 'product_code', 'item_code', 'part_code'],
  barcode: ['barcode', 'ean', 'gtin', 'upc', 'barcode_number'],
  price: ['price', 'selling_price', 'sale_price', 'amount', 'rate'],
  mrp: ['mrp', 'retail_price', 'list_price', 'mrp_price', 'max_retail_price'],
  image: ['image', 'image_url', 'img', 'img_url', 'photo', 'picture', 'image_link'],
  source: ['source', 'source_url', 'origin', 'vendor_url', 'link'],
  fitmentText: ['fitment', 'applies_to', 'fitment_text', 'vehicle_info', 'vehicles', 'car'],
  description: ['description', 'desc', 'details', 'notes', 'remarks'],
  yearFrom: ['year_from', 'year_start', 'from_year', 'yr_from'],
  yearTo: ['year_to', 'year_end', 'to_year', 'yr_to'],
  fuel: ['fuel', 'fuel_type', 'power_type'],
  hindiAlias: ['hindi_alias', 'hindi_name', 'alias_hi', 'hindi'],
  yearFromCol: ['year_from', 'year_start', 'from_year', 'yr_from'],
  yearToCol: ['year_to', 'year_end', 'to_year', 'yr_to'],
  fuelCol: ['fuel', 'fuel_type', 'power_type'],
  hindiAliasCol: ['hindi_alias', 'hindi_name', 'alias_hi', 'hindi'],
  verifiedRank: ['verified_rank', 'verified', 'rank_verified'],
  hsn: ['hsn', 'hs_code', 'hsn_code'],
  unit: ['unit', 'uom', 'unit_of_measure'],
  position: ['position', 'side', 'placement', 'location_on_vehicle'],
  // ── v1.2.6 rich-detail columns ──
  origin: ['brand_type_guess', 'brand_type', 'origin', 'part_origin', 'oem_aftermarket'],
  partNumberType: ['part_number_type', 'part_no_type', 'number_type', 'code_type'],
  replacementInterval: ['replacement_interval_hint', 'replacement_interval', 'replace_interval', 'service_interval'],
  otherPrice: ['other_source_price_inr', 'other_source_price', 'alternate_price', 'other_price'],
  otherSourceUrl: ['other_source_url', 'alternate_source_url', 'other_url', 'alternate_url'],
  manufacturerVerified: ['manufacturer_verified', 'mfr_verified', 'manufacturer_check'],
  crosscheckSource: ['crosscheck_source', 'cross_check_source', 'crosschecked_by'],
  crosscheckStatus: ['crosscheck_status', 'cross_check_status', 'crosscheck_note'],
  verificationStatus: ['verification_status', 'verify_status', 'verified_status'],
  notes: ['notes', 'note', 'remarks', 'remark', 'comment'],
  compatibleModelCount: ['compatible_model_count', 'compat_model_count', 'model_count', 'compatible_models'],
  sourceCategoryRaw: ['source_category_raw', 'source_category', 'raw_category', 'category_raw'],
  fuelApplicability: ['fuel_applicability', 'fuel_applicable', 'applicable_fuel'],
  yearApplicabilityRaw: ['year_applicability_raw', 'year_applicability', 'applicable_years', 'year_raw'],
  imagesJson: ['images_json', 'image_urls', 'images', 'gallery', 'image_list'],
  // ── schema-ready (absent from the shipped catalogue; filled by enrichment) ──
  country: ['country_of_origin', 'country', 'origin_country'],
  weight: ['weight', 'weight_g', 'weight_grams', 'net_weight'],
  dimensions: ['dimensions', 'dimension', 'size', 'package_dimensions'],
  manufacturerName: ['manufacturer_name', 'manufacturer', 'mfr_name'],
  manufacturerAddress: ['manufacturer_address', 'mfr_address', 'address'],
  warranty: ['warranty', 'warranty_months', 'warranty_text'],
};

function pickCol(cols: string[], aliases: string[]): string | null {
  const lower = cols.map((c) => c.toLowerCase());
  for (const a of aliases) {
    const i = lower.indexOf(a);
    if (i >= 0) return cols[i];
  }
  return null;
}
const qi = (col: string) => `"${col.replace(/"/g, '""')}"`;

/**
 * Optional image table. The merged catalogue keeps its 43,781 image rows in a
 * side table; older catalogues keep one URL on the part row. Both are handled —
 * a missing table is simply `exists: false` (no invented images).
 */
const IMAGE_TABLE_CANDIDATES = ['part_images', 'catalogue_images', 'images', 'part_image', 'product_images'];
async function introspectImages(
  db: CatalogueDbLike,
  hasTable: (t: string) => Promise<boolean>,
  tableCols: (t: string) => Promise<string[]>,
): Promise<SchemaMap['images']> {
  for (const candidate of IMAGE_TABLE_CANDIDATES) {
    if (!(await hasTable(candidate))) continue;
    const cols = await tableCols(candidate);
    const part = pickCol(cols, ['part_id', 'parts_id', 'part', 'catalog_id', 'product_id']);
    const url = pickCol(cols, ['url', 'image_url', 'image', 'src', 'path', 'uri']);
    if (part && url) return { exists: true, table: candidate, part, url };
  }
  return { exists: false, table: null, part: null, url: null };
}

export async function introspectCatalogueSchema(db: CatalogueDbLike): Promise<SchemaMap> {
  const tableCols = async (t: string): Promise<string[]> => {
    try {
      const rows = await db.getAllAsync<{ name?: string }>(`PRAGMA table_info(${qi(t)})`);
      return (rows || []).map((r) => String(r.name || '')).filter(Boolean);
    } catch { return []; }
  };
  const partsCols = await tableCols('parts');
  const col = {
    id: pickCol(partsCols, PART_ALIASES.id),
    name: pickCol(partsCols, PART_ALIASES.name),
    brand: pickCol(partsCols, PART_ALIASES.brand),
    category: pickCol(partsCols, PART_ALIASES.category),
    type: pickCol(partsCols, PART_ALIASES.type),
    subcategory: pickCol(partsCols, PART_ALIASES.subcategory),
    oem: pickCol(partsCols, PART_ALIASES.oem),
    partNumber: pickCol(partsCols, PART_ALIASES.partNumber),
    barcode: pickCol(partsCols, PART_ALIASES.barcode),
    price: pickCol(partsCols, PART_ALIASES.price),
    mrp: pickCol(partsCols, PART_ALIASES.mrp),
    image: pickCol(partsCols, PART_ALIASES.image),
    source: pickCol(partsCols, PART_ALIASES.source),
    fitmentText: pickCol(partsCols, PART_ALIASES.fitmentText),
    description: pickCol(partsCols, PART_ALIASES.description),
    yearFrom: pickCol(partsCols, PART_ALIASES.yearFrom),
    yearTo: pickCol(partsCols, PART_ALIASES.yearTo),
    yearFromCol: pickCol(partsCols, PART_ALIASES.yearFrom) || undefined,
    yearToCol: pickCol(partsCols, PART_ALIASES.yearTo) || undefined,
    fuelCol: pickCol(partsCols, PART_ALIASES.fuel) || undefined,
    hindiAliasCol: pickCol(partsCols, PART_ALIASES.hindiAlias) || undefined,
    fuel: pickCol(partsCols, PART_ALIASES.fuel),
    hindiAlias: pickCol(partsCols, PART_ALIASES.hindiAlias),
    verifiedRank: pickCol(partsCols, PART_ALIASES.verifiedRank),
    hsn: pickCol(partsCols, PART_ALIASES.hsn),
    unit: pickCol(partsCols, PART_ALIASES.unit),
    position: pickCol(partsCols, PART_ALIASES.position),
    origin: pickCol(partsCols, PART_ALIASES.origin),
    partNumberType: pickCol(partsCols, PART_ALIASES.partNumberType),
    replacementInterval: pickCol(partsCols, PART_ALIASES.replacementInterval),
    otherPrice: pickCol(partsCols, PART_ALIASES.otherPrice),
    otherSourceUrl: pickCol(partsCols, PART_ALIASES.otherSourceUrl),
    manufacturerVerified: pickCol(partsCols, PART_ALIASES.manufacturerVerified),
    crosscheckSource: pickCol(partsCols, PART_ALIASES.crosscheckSource),
    crosscheckStatus: pickCol(partsCols, PART_ALIASES.crosscheckStatus),
    verificationStatus: pickCol(partsCols, PART_ALIASES.verificationStatus),
    notes: pickCol(partsCols, PART_ALIASES.notes),
    compatibleModelCount: pickCol(partsCols, PART_ALIASES.compatibleModelCount),
    sourceCategoryRaw: pickCol(partsCols, PART_ALIASES.sourceCategoryRaw),
    fuelApplicability: pickCol(partsCols, PART_ALIASES.fuelApplicability),
    yearApplicabilityRaw: pickCol(partsCols, PART_ALIASES.yearApplicabilityRaw),
    imagesJson: pickCol(partsCols, PART_ALIASES.imagesJson),
    country: pickCol(partsCols, PART_ALIASES.country),
    weight: pickCol(partsCols, PART_ALIASES.weight),
    dimensions: pickCol(partsCols, PART_ALIASES.dimensions),
    manufacturerName: pickCol(partsCols, PART_ALIASES.manufacturerName),
    manufacturerAddress: pickCol(partsCols, PART_ALIASES.manufacturerAddress),
    warranty: pickCol(partsCols, PART_ALIASES.warranty),
  };
  const vehiclesCols = await tableCols('vehicles');
  const compatCols = await tableCols('compat');
  const hasTable = async (t: string): Promise<boolean> => {
    try {
      const row = await db.getFirstAsync<{ n?: number }>(
        `SELECT COUNT(*) AS n FROM sqlite_master WHERE type IN ('table','view') AND name = ?`, [t],
      );
      return Number(row?.n || 0) > 0;
    } catch { return false; }
  };
  let hasFts = false;
  let ftsIdColumn: string | null = null;
  try {
    const ftsRow = await db.getFirstAsync<{ sql?: string }>(
      "SELECT sql FROM sqlite_master WHERE type='table' AND name='parts_fts'",
    );
    const ftsSql = String(ftsRow?.sql || '');
    hasFts = !!ftsRow && /fts5/i.test(ftsSql);
    // Join-key safety (Bug 17): an external-content FTS indexes parts.rowid,
    // so the join must be parts.rowid = parts_fts.rowid — joining on a TEXT
    // parts.id can pair one part's title with another part's row/fitment.
    // A standalone FTS that declares an id column joins on that column.
    if (hasFts && !/content\s*=/i.test(ftsSql)) {
      const inside = (ftsSql.match(/fts5\s*\(([\s\S]*)\)\s*;?\s*$/i) || [])[1] || '';
      const declared = inside.split(',').map((x) => x.trim().split(/\s+/)[0].replace(/^["`[]|["`\]]$/g, '')).filter((x) => x && !x.includes('='));
      const wanted = new Set([col.id, ...PART_ALIASES.id].filter(Boolean).map((x) => String(x).toLowerCase()));
      ftsIdColumn = declared.find((x) => wanted.has(x.toLowerCase())) || null;
    }
  } catch { hasFts = false; }
  return {
    partsCols,
    col,
    hasFts,
    ftsIdColumn,
    vehicles: {
      exists: vehiclesCols.length > 0,
      id: pickCol(vehiclesCols, ['id', 'vehicle_id']),
      make: pickCol(vehiclesCols, ['make', 'brand', 'manufacturer', 'oem_make']),
      model: pickCol(vehiclesCols, ['model', 'vehicle', 'name', 'model_name']),
      year: pickCol(vehiclesCols, ['year', 'years', 'year_range', 'years_range', 'production_years', 'model_year']),
      yearFrom: pickCol(vehiclesCols, ['year_from', 'from_year', 'start_year', 'year_start', 'production_from']),
      yearTo: pickCol(vehiclesCols, ['year_to', 'to_year', 'end_year', 'year_end', 'production_to']),
      engine: pickCol(vehiclesCols, ['engine', 'variant', 'engine_type', 'motor']),
      fuel: pickCol(vehiclesCols, ['fuel', 'fuel_type', 'petrol_diesel']),
    },
    compat: {
      exists: compatCols.length > 0,
      part: pickCol(compatCols, ['part_id', 'parts_id', 'part', 'product_id']),
      vehicle: pickCol(compatCols, ['vehicle_id', 'vehicles_id', 'vehicle', 'car_id']),
      year: pickCol(compatCols, ['year', 'years', 'year_range', 'model_year']),
      yearFrom: pickCol(compatCols, ['year_from', 'from_year', 'start_year', 'year_start']),
      yearTo: pickCol(compatCols, ['year_to', 'to_year', 'end_year', 'year_end']),
      confidence: pickCol(compatCols, ['confidence', 'score', 'match_confidence']),
      fuel: pickCol(compatCols, ['fuel', 'fuel_type', 'applicable_fuel']),
    },
    // Optional tables (schema-ready): a catalogue without them hides the
    // seller-offers and price-history sections entirely.
    extras: {
      offers: await hasTable('offers') || await hasTable('part_offers') || await hasTable('seller_offers'),
      priceHistory: await hasTable('price_history') || await hasTable('part_price_history') || await hasTable('price_history_daily'),
    },
    images: await introspectImages(db, hasTable, tableCols),
  };
}

function toMoney(v: unknown): number {
  const n = parseFloat(String(v ?? ''));
  if (!isFinite(n) || n <= 0) return 0;
  // Defensive unit handling: catalogue prices are expected in rupees; values
  // that look like paise (> ₹200,000) are converted.
  return n > 200000 ? Math.round((n / 100) * 100) / 100 : n;
}
const asStr = (v: unknown): string => (v === null || v === undefined ? '' : String(v));

type RawPartRow = Record<string, unknown>;
function mapPartRow(r: RawPartRow): CataloguePart {
  return {
    id: asStr(r.id),
    name: asStr(r.name),
    brand: asStr(r.brand),
    category: asStr(r.category),
    type: asStr(r.sel_type),
    subcategory: asStr(r.sel_subcat),
    oem: asStr(r.oem),
    partNumber: asStr(r.part_number),
    barcode: asStr(r.barcode),
    price: toMoney(r.price),
    mrp: toMoney(r.mrp),
    imageUrl: isPlaceholderImageUrl(asStr(r.image)) ? '' : asStr(r.image), // Bug 16: placeholder graphics render as the category icon
    source: asStr(r.source),
    yearFrom: (r.sel_year_from === undefined || r.sel_year_from === null || r.sel_year_from === '' || +r.sel_year_from === 0) ? null : +(r.sel_year_from as string | number),
    yearTo: (r.sel_year_to === undefined || r.sel_year_to === null || r.sel_year_to === '' || +r.sel_year_to === 0) ? null : +r.sel_year_to,
    fuel: asStr(r.sel_fuel),
    hindiAlias: asStr(r.sel_hindi_alias),
    verifiedRank: Number(r.sel_verified_rank) || 0,
    hsn: asStr(r.sel_hsn),
    unit: asStr(r.sel_unit),
    fitmentText: asStr(r.fitment_text),
    description: asStr(r.description),
    fitModels: [],
    fitMakes: [],
    // ── v1.2.6 rich-detail fields (empty string / 0 when the column is absent) ──
    origin: asStr(r.sel_origin),
    partNumberType: asStr(r.sel_pn_type),
    replacementInterval: asStr(r.sel_replace),
    otherPrice: toMoney(r.sel_other_price),
    otherSourceUrl: asStr(r.sel_other_url),
    manufacturerVerified: asStr(r.sel_mfr_verified),
    crosscheckSource: asStr(r.sel_crosscheck_src),
    crosscheckStatus: asStr(r.sel_crosscheck_status),
    verificationStatus: asStr(r.sel_verification),
    notes: asStr(r.sel_notes),
    compatibleModelCount: Math.max(0, Math.floor(Number(r.sel_compat_count) || 0)),
    sourceCategoryRaw: asStr(r.sel_source_category),
    fuelApplicability: asStr(r.sel_fuel_applicability),
    yearApplicabilityRaw: asStr(r.sel_year_raw),
    position: asStr(r.sel_position),
    images: parseImageList(r.sel_images),
    country: asStr(r.sel_country),
    weight: asStr(r.sel_weight),
    dimensions: asStr(r.sel_dimensions),
    manufacturerName: asStr(r.sel_mfr_name),
    manufacturerAddress: asStr(r.sel_mfr_address),
    warranty: asStr(r.sel_warranty),
  };
}

/**
 * Multi-image support: an explicit JSON array column, a pipe/comma separated
 * string, or nothing at all. Real http(s) URLs only, de-duplicated, capped at
 * MAX_DETAIL_IMAGES — a corrupt value can never crash the screen.
 */
function parseImageList(v: unknown): string[] {
  const raw = asStr(v).trim();
  if (!raw) return [];
  let parts: string[] = [];
  if (raw.startsWith('[')) {
    try {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) parts = arr.map((x) => asStr(x));
    } catch { parts = []; }
  }
  if (!parts.length) parts = raw.split(/[|,]/).map((x) => x.trim().replace(/^["'[]+|["'\]]+$/g, ''));
  const out: string[] = [];
  for (const p of parts) {
    const t = p.trim();
    if (!/^https?:\/\//i.test(t)) continue;
    if (!out.includes(t)) out.push(t);
    if (out.length >= MAX_DETAIL_IMAGES) break;
  }
  return out;
}

function partSelectList(s: SchemaMap): string {
  const f = (col: string | null, aliasName: string, dflt = "''") =>
    col ? `parts.${qi(col)} AS ${qi(aliasName)}` : `${dflt} AS ${qi(aliasName)}`;
  const idExpr = s.col.id ? `parts.${qi(s.col.id)}` : 'parts.rowid';
  return [
    `${idExpr} AS id`,
    f(s.col.name, 'name'),
    f(s.col.brand, 'brand'),
    f(s.col.category, 'category'),
    f(s.col.type, 'sel_type'),
    f(s.col.subcategory, 'sel_subcat'),
    f(s.col.oem, 'oem'),
    f(s.col.partNumber, 'part_number'),
    f(s.col.barcode, 'barcode'),
    f(s.col.price, 'price', '0'),
    f(s.col.mrp, 'mrp', '0'),
    f(s.col.image, 'image'),
    f(s.col.source, 'source'),
    f(s.col.fitmentText, 'fitment_text'),
    f(s.col.description, 'description'),
    f(s.col.yearFrom, 'sel_year_from', '0'),
    f(s.col.yearTo, 'sel_year_to', '0'),
    f(s.col.fuel, 'sel_fuel'),
    f(s.col.hindiAlias, 'sel_hindi_alias'),
    f(s.col.verifiedRank, 'sel_verified_rank', '0'),
    f(s.col.hsn, 'sel_hsn'),
    f(s.col.unit, 'sel_unit'),
    f(s.col.position, 'sel_position'),
    // v1.2.6 rich-detail columns — every one degrades to '' / 0 when absent,
    // so an OLD catalogue file (no such columns) maps exactly as before.
    f(s.col.origin, 'sel_origin'),
    f(s.col.partNumberType, 'sel_pn_type'),
    f(s.col.replacementInterval, 'sel_replace'),
    f(s.col.otherPrice, 'sel_other_price', '0'),
    f(s.col.otherSourceUrl, 'sel_other_url'),
    f(s.col.manufacturerVerified, 'sel_mfr_verified'),
    f(s.col.crosscheckSource, 'sel_crosscheck_src'),
    f(s.col.crosscheckStatus, 'sel_crosscheck_status'),
    f(s.col.verificationStatus, 'sel_verification'),
    f(s.col.notes, 'sel_notes'),
    f(s.col.compatibleModelCount, 'sel_compat_count', '0'),
    f(s.col.sourceCategoryRaw, 'sel_source_category'),
    f(s.col.fuelApplicability, 'sel_fuel_applicability'),
    f(s.col.yearApplicabilityRaw, 'sel_year_raw'),
    f(s.col.imagesJson, 'sel_images'),
    f(s.col.country, 'sel_country'),
    f(s.col.weight, 'sel_weight'),
    f(s.col.dimensions, 'sel_dimensions'),
    f(s.col.manufacturerName, 'sel_mfr_name'),
    f(s.col.manufacturerAddress, 'sel_mfr_address'),
    f(s.col.warranty, 'sel_warranty'),
  ].join(', ');
}

// ── Marker hash (size + sampled FNV-1a) ───────────────────────────────────────
function fnv1a(bytes: Uint8Array): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) {
    h ^= bytes[i];
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16);
}

// ── Extraction ────────────────────────────────────────────────────────────────
const MARKER_KEY = 'catalogue_marker';
const FINAL_NAME = 'catalogue.db';
const TMP_NAME = 'catalogue.db.tmp';

function sqliteDirInfo(): { dirPath: string; dirUri: string } {
  const dd = String((SQLite as unknown as { defaultDatabaseDirectory?: unknown }).defaultDatabaseDirectory || '');
  if (dd) {
    const dirUri = dd.startsWith('file:') ? dd : `file://${dd.startsWith('/') ? '' : '/'}${dd}`;
    return { dirPath: dd, dirUri };
  }
  return { dirPath: '', dirUri: '' };
}

/** Pure gzip decompress with chunk callbacks (testable without native modules). */
export function gunzipToChunks(input: Uint8Array, onChunk: (chunk: Uint8Array) => void): void {
  const dec = new Decompress((chunk) => { onChunk(chunk); });
  const SLICE = 512 * 1024;
  for (let off = 0; off < input.length; off += SLICE) {
    dec.push(input.subarray(off, Math.min(input.length, off + SLICE)), false);
  }
  dec.push(new Uint8Array(0), true);
}

async function validateCatalogueFile(dbName: string): Promise<{ ok: boolean; count: number; error: string }> {
  let db: SQLite.SQLiteDatabase | null = null;
  try {
    db = await SQLite.openDatabaseAsync(dbName, { useNewConnection: true });
    await db.execAsync('PRAGMA query_only = ON;').catch(() => undefined);
    const like = db as unknown as CatalogueDbLike;
    const sch = await introspectCatalogueSchema(like);
    if (!sch.partsCols.length) return { ok: false, count: 0, error: 'No parts table in catalogue file' };
    const row = await like.getFirstAsync<{ c?: number }>('SELECT COUNT(*) AS c FROM parts');
    const count = row ? Number(row.c) || 0 : 0;
    return { ok: count > 0, count, error: count > 0 ? '' : 'Catalogue parts table is empty' };
  } catch (e) {
    return { ok: false, count: 0, error: e instanceof Error ? e.message : 'Catalogue file is not a readable SQLite database' };
  } finally {
    if (db) { try { await db.closeAsync(); } catch { /* noop */ } }
  }
}

let ensurePromise: Promise<CatalogueStatus> | null = null;

export function ensureCatalogue(): Promise<CatalogueStatus> {
  if (ensurePromise) return ensurePromise;
  ensurePromise = doEnsure().catch((e) => {
    setStatus({ stage: 'error', error: e instanceof Error ? e.message : 'Catalogue setup failed' });
    return status;
  });
  return ensurePromise;
}

/** Set only by an explicit owner request — the ONE path allowed to replace an
 *  existing catalogue file. Everything else adopts what is on the phone. */
let forceReextract = false;

/**
 * Re-check the catalogue on this phone.
 *
 * v1.2.8 — DESTRUCTIVE ONLY ON REQUEST. The owner injects their own merged
 * catalogue.db; a retry must never re-extract over it. With no argument this
 * re-validates the file that is already there (adopting it if it is a real
 * catalogue) and just rebuilds the caches/indexes. Pass `{ overwrite: true }`
 * to deliberately replace it with the bundled asset (the current file is
 * renamed to a `.bak` copy first, never deleted).
 */
export async function reextractCatalogue(opts: { overwrite?: boolean } = {}): Promise<CatalogueStatus> {
  ensurePromise = null;
  dbHandle = null;
  schema = null;
  countCache = null;
  facetsCache = null;
  browseCache = null;
  chipCache = null;
  catRawCache = null;
  if (opts.overwrite) {
    forceReextract = true;
    await setSetting(MARKER_KEY, '').catch(() => undefined);
  }
  setStatus({ stage: 'idle', progress: 0, error: '' });
  return ensureCatalogue();
}

/** Probe an existing catalogue file without ever writing to it. */
async function probeCatalogueFile(dbName: string): Promise<{ ok: boolean; parts: number; headerOk: boolean; error: string }> {
  const v = await validateCatalogueFile(dbName);
  return { ok: v.ok, parts: v.count, headerOk: v.ok, error: v.error };
}

/** Rename an unusable catalogue aside instead of deleting it in place. */
async function stashUnusableCatalogue(FS: typeof import('expo-file-system'), dir: import('expo-file-system').Directory, finalFile: import('expo-file-system').File): Promise<string> {
  const name = `catalogue.db.unusable-${Date.now()}`;
  try {
    const target = new FS.File(dir, name);
    if (target.exists) target.delete();
    finalFile.move(target);
    return name;
  } catch {
    return '';
  }
}

async function doEnsure(): Promise<CatalogueStatus> {
  const { Asset } = await import('expo-asset');
  const FS = await import('expo-file-system');
  const gzModule = require('../assets/catalogue.db.gz');
  const gzId = (gzModule && (gzModule.default ?? gzModule)) as number;
  const asset = Asset.fromModule(gzId);
  await asset.downloadAsync().catch(() => undefined);
  const assetUri = asset.localUri || asset.uri;
  if (!assetUri) {
    setStatus({ stage: 'invalid', error: 'Bundled catalogue asset could not be located — reinstall the app.' });
    return status;
  }

  const { dirPath, dirUri } = sqliteDirInfo();
  if (!dirPath) {
    setStatus({ stage: 'error', error: 'SQLite directory unavailable on this device.' });
    return status;
  }
  const dir = new FS.Directory(dirUri);
  try { dir.create({ intermediates: true, idempotent: true }); } catch { /* exists */ }
  const finalFile = new FS.File(dir, FINAL_NAME);

  // Sampled marker from the bundled gzip (size + head/tail hash).
  const srcFile = new FS.File(assetUri);
  const handle = srcFile.open(FS.FileMode.ReadOnly);
  const gzSize = handle.size ?? 0;
  handle.offset = 0;
  const head = await handle.readBytes(Math.min(256 * 1024, gzSize));
  handle.offset = Math.max(0, gzSize - 256 * 1024);
  const tail = await handle.readBytes(256 * 1024);
  const marker = `${gzSize}:${fnv1a(head)}:${fnv1a(tail)}`;
  const stored = await getSetting(MARKER_KEY, '').catch(() => '');
  void stored;

  // ── v1.2.8 ADOPTION GUARD — THE OWNER'S CATALOGUE IS NEVER OVERWRITTEN ────
  // The owner injects their own merged catalogue.db (~202,918 parts) into this
  // directory. The bundle marker is computed from the bundled asset, so after an
  // injection it can NEVER match — the old code read that as "re-extract" and
  // would have deleted + replaced the injected 202k database with the bundled
  // placeholder. That is exactly what must not happen, so an existing file is
  // probed first and ADOPTED whenever it is a readable catalogue with ≥1 part:
  // no delete, no copy, no re-seed, no truncation, no write of any kind to it.
  if (finalFile.exists && !forceReextract) {
    setStatus({ stage: 'validating', progress: 1, marker });
    const probe = await probeCatalogueFile(FINAL_NAME);
    const decision = classifyExistingCatalogue(true, probe);
    if (decision === 'adopt') {
      handle.close();
      countCache = probe.parts;
      const adoptedMarker = `adopted:${probe.parts}:${marker}`;
      await setSetting(MARKER_KEY, adoptedMarker).catch(() => undefined);
      setStatus({ stage: 'ready', count: probe.parts, error: '', marker: adoptedMarker, note: ADOPTED_NOTE });
      return status;
    }
    // Present but unusable: rename it aside (never delete in place) so a broken
    // file is still recoverable, then fall through to extraction.
    const stashed = await stashUnusableCatalogue(FS, dir, finalFile);
    setStatus({
      stage: 'extracting', progress: 0, marker,
      note: stashed ? `Unreadable catalogue kept as ${stashed}` : 'Unreadable catalogue file present',
    });
  }
  forceReextract = false;

  // Fast path: same bundle asset + extracted file present -> validate quickly.
  if (stored === marker && finalFile.exists) {
    setStatus({ stage: 'validating', progress: 1, marker });
    const v = await validateCatalogueFile(FINAL_NAME);
    handle.close();
    if (v.ok) {
      countCache = v.count;
      setStatus({ stage: 'ready', count: v.count, error: '', marker });
      return status;
    }
    // Marker matched but file is bad — fall through and re-extract once.
  }

  // Extract (chunked, yielding so progress UI updates and the JS thread stays responsive).
  setStatus({ stage: 'extracting', progress: 0, marker });
  const tmpFile = new FS.File(dir, TMP_NAME);
  try { if (tmpFile.exists) tmpFile.delete(); } catch { /* noop */ }
  tmpFile.create({ intermediates: true });
  handle.offset = 0;
  // Batched appends: decompressed chunks accumulate in RAM only up to ~2 MB,
  // then flush as ONE write — the 66 MB output file is never held whole, and
  // we don't pay a filesystem write per small chunk either.
  const pending: Uint8Array[] = [];
  let pendingBytes = 0;
  const dec = new Decompress((chunk) => { pending.push(chunk); pendingBytes += chunk.length; });
  const drain = async (force = false) => {
    if (!pending.length || (!force && pendingBytes < 2 * 1024 * 1024)) return;
    const total = pendingBytes;
    const merged = new Uint8Array(total);
    let off = 0;
    for (const c of pending) { merged.set(c, off); off += c.length; }
    pending.length = 0;
    pendingBytes = 0;
    await tmpFile.write(merged, { append: true });
  };
  let consumed = 0;
  const SLICE = 512 * 1024;
  try {
    for (;;) {
      const buf = await handle.readBytes(SLICE);
      if (!buf.length) break;
      dec.push(buf, false);
      await drain();
      consumed += buf.length;
      setStatus({ progress: gzSize ? consumed / gzSize : 0 });
      await new Promise<void>((r) => setTimeout(r, 0));
    }
    dec.push(new Uint8Array(0), true);
    await drain(true);
  } finally {
    handle.close();
  }

  // Validate temp file (SQLite header, then real open + parts count).
  setStatus({ stage: 'validating', progress: 1 });
  let headerOk = false;
  try {
    const h = tmpFile.open(FS.FileMode.ReadOnly);
    const first = await h.readBytes(16);
    h.close();
    const head16 = Array.from(first).map((b) => String.fromCharCode(b)).join('');
    headerOk = head16.startsWith('SQLite format 3');
  } catch { headerOk = false; }

  const invalid = async (reason: string) => {
    try { if (tmpFile.exists) tmpFile.delete(); } catch { /* noop */ }
    await setSetting(MARKER_KEY, `invalid:${marker}`).catch(() => undefined);
    setStatus({
      stage: 'invalid', count: 0,
      error: `${reason} — the bundled catalogue file could not be read. Reinstall the app to restore it. Your inventory, billing and scanner keep working.`,
      marker,
    });
    return status;
  };

  if (!headerOk) return invalid('Catalogue file is missing or invalid');
  const v = await validateCatalogueFile(TMP_NAME);
  if (!v.ok) return invalid(`Catalogue validation failed (${v.error})`);

  // Atomic commit: replace final file with the validated temp copy.
  try { if (finalFile.exists) finalFile.delete(); } catch { /* noop */ }
  await tmpFile.copy(finalFile);
  try { tmpFile.delete(); } catch { /* noop */ }
  await setSetting(MARKER_KEY, marker).catch(() => undefined);
  countCache = v.count;
  setStatus({ stage: 'ready', count: v.count, error: '', marker });
  return status;
}

// ── Opening (read-only) ───────────────────────────────────────────────────────
export async function openCatalogueDb(): Promise<{ db: CatalogueDbLike; schema: SchemaMap } | null> {
  if (dbHandle) {
    if (!schema) schema = await introspectCatalogueSchema(dbHandle);
    return { db: dbHandle, schema };
  }
  const st = await ensureCatalogue();
  if (st.stage !== 'ready') return null;
  try {
    const raw = await SQLite.openDatabaseAsync(FINAL_NAME, { useNewConnection: true });
    schema = await ensureSchema(raw as unknown as CatalogueDbLike);
    // One-time index build on the extracted copy (brand/category/type/oem/
    // part-no/barcode + vehicle/compat lookups). Guarded — on a read-only
    // filesystem or tiny placeholder DB this is a harmless no-op.
    await ensureCatalogueIndexes(schema, st.marker).catch(() => undefined);
    // v1.2.8 SCALE LAYER (200k merged catalogue): normalised-code / name-prefix
    // / category+id / compat composites / images-by-part indexes plus planner
    // statistics. Additive only (CREATE INDEX IF NOT EXISTS + ANALYZE), guarded
    // by SCALE_INDEX_VERSION and the catalogue's content fingerprint, so it
    // re-runs automatically after the owner injects a new database and NEVER
    // writes/deletes a part row. All failures are swallowed: a catalogue
    // without them still works, just slower.
    try {
      lastIndexRun = await ensureScaleIndexes(raw as unknown as Parameters<typeof ensureScaleIndexes>[0], schema)
        .catch(() => null);
    } catch { lastIndexRun = null; }
    // Read-tuned session pragmas (safe under query_only): bigger page cache
    // for repeated filtered scans over 89k rows, temp tables in RAM.
    await raw.execAsync('PRAGMA query_only = ON; PRAGMA cache_size = -16000; PRAGMA temp_store = MEMORY;').catch(() => undefined);
    dbHandle = raw as unknown as CatalogueDbLike;
    // Picker counts (vehicle / category / brand): restore from the persisted
    // fingerprint-keyed cache immediately, otherwise compute in the background
    // so the first paint is never blocked. Fire-and-forget by design.
    void readCachedCounts().then((cached) => {
      if (cached) return;
      void warmCatalogueCounts(dbHandle as unknown as Parameters<typeof warmCatalogueCounts>[0], schema as unknown as Parameters<typeof warmCatalogueCounts>[1], {
        canonCategory: canonicalCategory,
        canonBrand: canonicalBrand,
        canonMake: canonicalMake,
      });
    }).catch(() => undefined);
    return { db: dbHandle, schema };
  } catch {
    return null;
  }
}

const IDX_MARKER_KEY = 'catalogue_idx_marker_v1';
const FACETS_PERSIST_KEY = 'catalogue_facets_v2';

/**
 * Create the lookup indexes the filters/search actually use, once per
 * extracted catalogue file (keyed by the bundle marker). The shipped asset
 * is never modified — indexes live in our extracted copy. All failures are
 * swallowed: a catalogue without these indexes still works, just slower.
 */
async function ensureCatalogueIndexes(sch: SchemaMap, marker: string): Promise<void> {
  if (!marker) return;
  const done = await getSetting(IDX_MARKER_KEY, '').catch(() => '');
  if (done === marker) return;
  const idxDb = await SQLite.openDatabaseAsync(FINAL_NAME, { useNewConnection: true });
  try {
    const stmts: string[] = [];
    const onParts = (col: string | null, name: string) => {
      if (col) stmts.push(`CREATE INDEX IF NOT EXISTS ${name} ON parts (${qi(col)});`);
    };
    onParts(sch.col.brand, 'idx_cat_brand');
    onParts(sch.col.category, 'idx_cat_category');
    onParts(sch.col.type, 'idx_cat_type');
    onParts(sch.col.subcategory, 'idx_cat_subcategory');
    onParts(sch.col.oem, 'idx_cat_oem');
    onParts(sch.col.partNumber, 'idx_cat_partno');
    onParts(sch.col.barcode, 'idx_cat_barcode');
    onParts(sch.col.yearFrom, 'idx_cat_year_from');
    onParts(sch.col.yearTo, 'idx_cat_year_to');
    onParts(sch.col.fuel, 'idx_cat_fuel');
    if (sch.vehicles.exists && sch.vehicles.make) {
      stmts.push(`CREATE INDEX IF NOT EXISTS idx_cat_veh_make ON vehicles (${qi(sch.vehicles.make)});`);
    }
    if (sch.vehicles.exists && sch.vehicles.model) {
      stmts.push(`CREATE INDEX IF NOT EXISTS idx_cat_veh_model ON vehicles (${qi(sch.vehicles.model)});`);
    }
    if (sch.compat.exists && sch.compat.part) {
      stmts.push(`CREATE INDEX IF NOT EXISTS idx_cat_compat_part ON compat (${qi(sch.compat.part)});`);
    }
    // v1.2.1+ vehicle-first browse joins vehicles -> compat on the vehicle
    // column; without this index every cascade step scans compat.
    if (sch.compat.exists && sch.compat.vehicle) {
      stmts.push(`CREATE INDEX IF NOT EXISTS idx_cat_compat_vehicle ON compat (${qi(sch.compat.vehicle)});`);
    }
    for (const q of stmts) await idxDb.execAsync(q).catch(() => undefined);
  } finally {
    await idxDb.closeAsync().catch(() => undefined);
  }
  await setSetting(IDX_MARKER_KEY, marker).catch(() => undefined);
}

export async function getCatalogueCount(): Promise<number> {
  if (countCache !== null) return countCache;
  const opened = await openCatalogueDb();
  if (!opened) return 0;
  try {
    const row = await opened.db.getFirstAsync<{ c?: number }>('SELECT COUNT(*) AS c FROM parts');
    countCache = row ? Number(row.c) || 0 : 0;
  } catch { countCache = 0; }
  return countCache;
}

// ── v1.2.8 scale API (counts + plan inspection for screens and tests) ───────
/**
 * Picker counts (vehicle makes/models, canonical categories, brands) with the
 * persisted fingerprint-keyed cache. First call after a catalogue change
 * computes them (index-only GROUP BYs); every later call is a memory read.
 * A screen may call `getCatalogueCountsSnapshot()` first and paint placeholders
 * while the background warm-up finishes.
 */
export async function getCatalogueScaleCounts(opts: { force?: boolean } = {}): Promise<CatalogueCounts | null> {
  const opened = await openCatalogueDb();
  if (!opened) return null;
  try {
    if (opts.force) await invalidateScaleCounts();
    return await getCatalogueCounts(opened.db, opened.schema, {
      canonCategory: canonicalCategory, canonBrand: canonicalBrand, canonMake: canonicalMake,
    });
  } catch { return null; }
}

/** Placeholder-friendly snapshot: `state` is idle | computing | ready. */
export function getCatalogueCountsSnapshot(): { state: 'idle' | 'computing' | 'ready'; counts: CatalogueCounts | null } {
  return getCountsSnapshot();
}

/** Drop the cached counts (memory + disk) — used by tests and the owner. */
export async function invalidateScaleCounts(): Promise<void> {
  const { invalidateCounts } = await import('./catalogueScale');
  await invalidateCounts();
  browseCache = null;
  chipCache = null;
}

/** EXPLAIN QUERY PLAN for a catalogue query (tests + the audit report). */
export async function explainCataloguePlan(sql: string, params: unknown[] = []): Promise<string[]> {
  const opened = await openCatalogueDb();
  if (!opened) return ['catalogue not ready'];
  return explainQueryPlan(opened.db, sql, params);
}

/** The index plan this catalogue would use (column-guarded). */
export function catalogueIndexPlan(): Array<{ name: string; table: string; purpose: string }> {
  if (!schema) return [];
  return scaleIndexSpecs(schema).map((s) => ({ name: s.name, table: s.table, purpose: s.purpose }));
}

/** Test hook: inject a DB handle (better-sqlite3 shim in the harness). */
export function __setCatalogueDbForTests(db: CatalogueDbLike | null): void {
  dbHandle = db;
  schema = null;
  countCache = null;
  facetsCache = null;
  browseCache = null;
  chipCache = null;
  catRawCache = null;
  lastIndexRun = null;
  __resetScaleCaches();
}
export function __resetCatalogueForTests(): void {
  dbHandle = null;
  schema = null;
  countCache = null;
  facetsCache = null;
  browseCache = null;
  chipCache = null;
  catRawCache = null;
  ensurePromise = null;
  lastIndexRun = null;
  __resetScaleCaches();
  setStatus({ stage: 'idle', progress: 0, count: 0, error: '', marker: '' });
}

async function ensureSchema(db: CatalogueDbLike): Promise<SchemaMap> {
  if (!schema) schema = await introspectCatalogueSchema(db);
  return schema;
}

// ── Exact lookup (scanner fast-path) ──────────────────────────────────────────
export type CatalogueMatchField = 'oem' | 'part_number' | 'barcode';
export interface CatalogueExactHit { part: CataloguePart; matchedOn: CatalogueMatchField }

const normExpr = (col: string) =>
  `REPLACE(REPLACE(REPLACE(REPLACE(UPPER(COALESCE(${qi(col)},'')),' ',''),'-',''),'.',''),'/','')`;

export async function exactLookupCatalogue(token: string): Promise<CatalogueExactHit[]> {
  const opened = await openCatalogueDb();
  if (!opened) return [];
  const { db, schema: sch } = opened;
  return exactLookupWith(db, sch, token);
}

export async function exactLookupWith(db: CatalogueDbLike, sch: SchemaMap, token: string): Promise<CatalogueExactHit[]> {
  const raw = (token || '').trim();
  if (!raw) return [];
  const norm = normalizePartCode(raw);
  const fields: Array<{ col: string | null; field: CatalogueMatchField }> = [
    { col: sch.col.oem, field: 'oem' },
    { col: sch.col.partNumber, field: 'part_number' },
    { col: sch.col.barcode, field: 'barcode' },
  ].filter((f): f is { col: string; field: CatalogueMatchField } => !!f.col);
  if (!fields.length || !sch.partsCols.length) return [];

  const clauses: string[] = [];
  const params: unknown[] = [];
  for (const f of fields) {
    clauses.push(`${qi(f.col as string)} = ? COLLATE NOCASE`);
    params.push(raw);
  }
  for (const f of fields) {
    clauses.push(`${normExpr(f.col as string)} = ?`);
    params.push(norm);
  }
  let rows: RawPartRow[] = [];
  try {
    rows = await db.getAllAsync<RawPartRow>(
      `SELECT ${partSelectList(sch)} FROM parts WHERE ${clauses.join(' OR ')} LIMIT 10`,
      params,
    );
  } catch { return []; }

  return rows.map((r) => {
    const part = mapPartRow(r);
    let matchedOn: CatalogueMatchField = 'part_number';
    if (part.oem && (part.oem.toUpperCase() === raw.toUpperCase() || normalizePartCode(part.oem) === norm)) matchedOn = 'oem';
    else if (part.barcode && (part.barcode === raw || normalizePartCode(part.barcode) === norm)) matchedOn = 'barcode';
    return { part, matchedOn };
  });
}

/**
 * Scanner entry point: offline catalogue exact lookup for one token.
 * Returns the first hit plus the live catalogue size, or null. When shared
 * catalogue filters are active the hit must also pass partMatchesFilters
 * (same logic as Catalogue/Inventory); a filtered-out exact match is
 * reported via excludedByFilters so the waterfall can say so.
 */
export async function lookupCatalogueToken(
  token: string,
  filters?: CatalogueFilterInput | null,
): Promise<{ hit: CatalogueExactHit; count: number; excludedByFilters?: CatalogueExactHit } | null> {
  try {
    const opened = await openCatalogueDb();
    if (!opened) return null;
    const { db, schema: sch } = opened;
    const hits = await exactLookupWith(db, sch, token);
    if (!hits.length) return null;
    const count = await getCatalogueCount();
    const active = normalizeCatalogueFilters(filters);
    if (!hasCatalogueFilters(active)) return { hit: hits[0], count };
    await enrichFitment(db, sch, hits.map((h) => h.part));
    const passing = hits.find((h) => partMatchesFilters(h.part, active));
    if (passing) return { hit: passing, count };
    return { hit: hits[0], count, excludedByFilters: hits[0] };
  } catch {
    return null;
  }
}

// ── Compat enrichment ─────────────────────────────────────────────────────────
async function enrichFitment(db: CatalogueDbLike, sch: SchemaMap, parts: CataloguePart[]): Promise<void> {
  if (!sch.compat.exists || !sch.compat.part || !sch.compat.vehicle || !sch.vehicles.exists || !sch.col.id) return;
  if (!sch.vehicles.make && !sch.vehicles.model && !sch.vehicles.year && !sch.vehicles.yearFrom && !sch.vehicles.yearTo
    && !sch.compat.year && !sch.compat.yearFrom && !sch.compat.yearTo) return;
  const ids = parts.map((p) => p.id).filter(Boolean);
  if (!ids.length) return;
  const vid = sch.vehicles.id || 'rowid';
  const expr = (prefix: string, col: string | null) => (col ? `${prefix}.${qi(col)}` : "''");
  for (let i = 0; i < ids.length; i += 200) {
    const slice = ids.slice(i, i + 200);
    const marks = slice.map(() => '?').join(',');
    try {
      const rows = await db.getAllAsync<{
        pid: string; make: string; model: string; year: string; year_from: string; year_to: string;
        cyear: string; cyear_from: string; cyear_to: string;
      }>(
        `SELECT c.${qi(sch.compat.part)} AS pid, ${expr('v', sch.vehicles.make)} AS make, ${expr('v', sch.vehicles.model)} AS model, `
        + `${expr('v', sch.vehicles.year)} AS year, ${expr('v', sch.vehicles.yearFrom)} AS year_from, ${expr('v', sch.vehicles.yearTo)} AS year_to, `
        + `${expr('c', sch.compat.year)} AS cyear, ${expr('c', sch.compat.yearFrom)} AS cyear_from, ${expr('c', sch.compat.yearTo)} AS cyear_to
         FROM compat c JOIN vehicles v ON v.${qi(vid)} = c.${qi(sch.compat.vehicle)}
         WHERE c.${qi(sch.compat.part)} IN (${marks})`,
        slice,
      );
      const byId = new Map<string, CataloguePart>();
      parts.forEach((p) => byId.set(p.id, p));
      for (const r of rows || []) {
        const part = byId.get(asStr(r.pid));
        if (!part) continue;
        const make = asStr(r.make);
        const model = asStr(r.model);
        const yearTxt = asStr(r.year) || asStr(r.cyear);
        const yf = asStr(r.year_from) || asStr(r.cyear_from);
        const yt = asStr(r.year_to) || asStr(r.cyear_to);
        if (model && !part.fitModels.includes(model)) part.fitModels.push(model);
        if (make && !part.fitMakes.includes(make)) part.fitMakes.push(make);
        if (!part.compat) part.compat = [];
        const crow: CompatRow = {
          make, model, year: yearTxt, engine: '', fuel: '',
          yearFrom: yf || undefined, yearTo: yt || undefined,
        };
        const key = `${make}|${model}|${yearTxt}|${yf}|${yt}`;
        if (!part.compat.some((c) => `${c.make}|${c.model}|${c.year}|${c.yearFrom || ''}|${c.yearTo || ''}` === key)) {
          part.compat.push(crow);
        }
      }
    } catch { /* compat enrichment is best-effort */ }
  }
}

// ── Semantic search ───────────────────────────────────────────────────────────
export interface CatalogueSearchOptions {
  limit?: number;
  offset?: number;
  // Legacy v1.2.0 names (kept working): category→type, brand→partBrand, make→vehicleBrand.
  category?: string;
  brand?: string;
  make?: string;
  model?: string;
  // v1.2.1 explicit filters.
  type?: string;
  partBrand?: string;
  vehicleBrand?: string;
  year?: number | string;
  yearFrom?: number | string;
  yearTo?: number | string;
  fuel?: string;
  /** Shared filter state (Catalogue screen, Inventory, scanner all use this). */
  catalogueFilters?: CatalogueFilterInput;
  /** Text-parsed filter keys the user removed via chips. */
  dismissedParsedFilters?: string[];
  inStockKeys?: Set<string>;
  /** Shop price override map: normalised code → inventory selling price/qty.
   *  When a catalogue part matches local stock, its inventory price wins. */
  inventoryByCode?: Map<string, { sellingPrice: number; qty: number; itemId: string }>;
  /** Paginated browse of the whole (filtered) catalogue, used when there is
   *  no search text: real SQL COUNT + LIMIT/OFFSET instead of ranking a capped
   *  candidate set, so totals stay exact on a 100k-row catalogue and the UI
   *  renders one page at a time. Text search keeps the ranked path. */
  browseAll?: boolean;
  /** Feature 6 hook: reorder the Search v2 ranking with embedding similarity.
   *  The callback must preserve Search v2 buckets (exact code / part-type
   *  tier / model) — see rerankWithEmbeddings in vectorSidecar.ts. Any throw
   *  keeps the Search v2 order. */
  rerank?: (ranked: ScoredPart[]) => ScoredPart[];
}
export interface CatalogueSearchResult {
  total: number;
  /** True when `total` is the bounded candidate pool, not a COUNT(*) scan. */
  totalIsCandidatePool?: boolean;
  items: ScoredPart[];
  parsed: ParsedQuery;
  appliedFilters: CatalogueFilterState;
  chips: AppliedCatalogueFilter[];
  /** v1.2.7: plain-English notes about relaxation ("vehicle used to rank, not
   *  filter"). Empty in the normal case. */
  notes?: string[];
}

// Text search materialises a BOUNDED candidate pool, ranks it in JS and then
// returns ONE page (≤ SEARCH_PAGE_MAX = 30). v1.2.5 dropped this from 400 to
// 200: the phone was OOM-killed while scrolling, and every candidate is a full
// part row + compat rows after enrichFitment(). 200 is still wide enough that
// the top page is stable, and it is never "the whole catalogue".
const CANDIDATE_CAP = 200;

function yearOptionNum(v: number | string | undefined): number | undefined {
  if (v === undefined) return undefined;
  if (typeof v === 'number') return v;
  const r = parseYearRange(v);
  return r ? r.yearFrom : undefined;
}
function yearOptionTo(v: number | string | undefined): number | undefined {
  if (v === undefined) return undefined;
  if (typeof v === 'number') return v;
  const r = parseYearRange(v);
  return r ? r.yearTo : undefined;
}

/**
 * One page of the whole (filtered) catalogue — no ranking, real COUNT(*),
 * SQL LIMIT/OFFSET. Rows are ordered by the catalogue id so pages are stable
 * and disjoint while the filter set is unchanged; unknown-fitment rows are
 * included (they are never orphaned by a vehicle filter they simply do not
 * match, and they always appear when no vehicle filter is set).
 */
async function browseAllPage(
  db: CatalogueDbLike,
  sch: SchemaMap,
  where: string[],
  params: unknown[],
  limit: number,
  offset: number,
  opts: CatalogueSearchOptions,
  parsed: ParsedQuery,
  filters: CatalogueFilterState,
  chips: AppliedCatalogueFilter[],
  rerank?: (ranked: ScoredPart[]) => ScoredPart[],
): Promise<CatalogueSearchResult | null> {
  const idExpr = sch.col.id ? `parts.${qi(sch.col.id)}` : 'parts.rowid';
  const whereSql = where.length ? ` WHERE ${where.join(' AND ')}` : '';
  try {
    const countRow = await db.getFirstAsync<{ n: number }>(`SELECT COUNT(*) AS n FROM parts${whereSql}`, params);
    const total = Math.max(0, Number(countRow && countRow.n) || 0);
    const rows = await db.getAllAsync<RawPartRow>(
      `SELECT ${partSelectList(sch)} FROM parts${whereSql} ORDER BY ${idExpr} ASC LIMIT ? OFFSET ?`,
      [...params, limit, offset],
    );
    const parts = (rows || []).map(mapPartRow);
    await enrichFitment(db, sch, parts);
    let items: ScoredPart[] = parts
      .filter((part) => (hasCatalogueFilters(filters) ? partMatchesFilters(part, filters) : true))
      .map((part) => ({
        part,
        score: 1,
        reasons: ['Catalogue'],
        inStockLabel: opts.inStockKeys && [part.oem, part.partNumber, part.barcode]
          .map(normalizePartCode).some((k) => k && opts.inStockKeys!.has(k)) ? 'In stock' : null,
      }));
    if (rerank) {
      try { items = rerank(items); } catch { /* keep catalogue order */ }
    }
    if (opts.inventoryByCode && opts.inventoryByCode.size) {
      for (const r of items) {
        const codes = [r.part.oem, r.part.partNumber, r.part.barcode].map(normalizePartCode).filter(Boolean);
        for (const c of codes) {
          const hit = opts.inventoryByCode.get(c);
          if (hit) { r.inventoryPrice = hit.sellingPrice; r.inventoryQty = hit.qty; r.inventoryItemId = hit.itemId; break; }
        }
        if (r.inventoryItemId && !r.inStockLabel) r.inStockLabel = 'In stock';
      }
    }
    return { total, items, parsed, appliedFilters: filters, chips };
  } catch {
    return null;
  }
}

/**
 * Wide SQL prefilter for the year filter (JS partMatchesFilters is the
 * authority after enrichment). Matches vehicle year_from/year_to columns,
 * compat year columns, year-text ranges via a start-year bound, and
 * fitment-text single-year mentions. Exotic fitment ranges that SQL cannot
 * see are rescued by the base-filter fetch in searchCatalogueSemantic.
 */
function buildYearSqlCondition(sch: SchemaMap, range: YearRange): { sql: string; params: unknown[] } | null {
  if (range.yearFrom === undefined && range.yearTo === undefined) return null;
  const lo = range.yearFrom ?? 1950;
  const hi = range.yearTo ?? 2035;
  const spanYears: number[] = [];
  if (hi - lo <= 12) for (let y = lo; y <= hi; y++) spanYears.push(y);
  const orParts: string[] = [];
  const params: unknown[] = [];

  const yearTextParts = (expr: string, ps: unknown[]): string[] => {
    const parts: string[] = [];
    for (const y of spanYears) { parts.push(`${expr} LIKE ?`); ps.push(`%${y}%`); }
    parts.push(`(CAST(substr(trim(${expr}),1,4) AS INTEGER) <= ? AND CAST(substr(trim(${expr}),1,4) AS INTEGER) >= ?)`);
    ps.push(hi, lo - 80);
    return parts;
  };
  const fromToParts = (prefix: string, fromCol: string | null, toCol: string | null, ps: unknown[]): string[] => {
    const parts: string[] = [];
    if (fromCol) {
      parts.push(`(CAST(${prefix}.${qi(fromCol)} AS INTEGER) = 0 OR CAST(${prefix}.${qi(fromCol)} AS INTEGER) <= ?)`);
      ps.push(hi);
    }
    if (toCol) {
      parts.push(`(CAST(${prefix}.${qi(toCol)} AS INTEGER) = 0 OR CAST(${prefix}.${qi(toCol)} AS INTEGER) >= ?)`);
      ps.push(lo);
    }
    return parts;
  };

  if (sch.compat.exists && sch.compat.part && sch.compat.vehicle && sch.vehicles.exists && sch.col.id
    && (sch.vehicles.year || sch.vehicles.yearFrom || sch.vehicles.yearTo || sch.compat.year || sch.compat.yearFrom || sch.compat.yearTo)) {
    const conds: string[] = [];
    const cp: unknown[] = [];
    conds.push(...fromToParts('v', sch.vehicles.yearFrom, sch.vehicles.yearTo, cp));
    conds.push(...fromToParts('c', sch.compat.yearFrom, sch.compat.yearTo, cp));
    if (sch.vehicles.year) conds.push(...yearTextParts(`v.${qi(sch.vehicles.year)}`, cp));
    if (sch.compat.year) conds.push(...yearTextParts(`c.${qi(sch.compat.year)}`, cp));
    if (conds.length) {
      const vid = sch.vehicles.id || 'rowid';
      orParts.push(`EXISTS (SELECT 1 FROM compat c JOIN vehicles v ON v.${qi(vid)} = c.${qi(sch.compat.vehicle)} WHERE c.${qi(sch.compat.part)} = parts.${qi(sch.col.id)} AND (${conds.join(' OR ')}))`);
      params.push(...cp);
    }
  }
  // DIRECT parts.year_from/year_to clause (catalogue upgrade): a superset
  // OR-branch — JS (partMatchesYearFilter) remains the authority.
  if (sch.col.yearFrom || sch.col.yearTo) {
    const parts2: string[] = [];
    if (sch.col.yearFrom) parts2.push(`(${qi(sch.col.yearFrom)} IS NULL OR CAST(${qi(sch.col.yearFrom)} AS INTEGER) = 0 OR CAST(${qi(sch.col.yearFrom)} AS INTEGER) <= ?)`);
    if (sch.col.yearTo) parts2.push(`(${qi(sch.col.yearTo)} IS NULL OR CAST(${qi(sch.col.yearTo)} AS INTEGER) = 0 OR CAST(${qi(sch.col.yearTo)} AS INTEGER) >= ?)`);
    if (parts2.length) {
      orParts.push(`(${parts2.join(' AND ')})`);
      if (sch.col.yearFrom) params.push(hi);
      if (sch.col.yearTo) params.push(lo);
    }
  }
  if (sch.col.fitmentText && spanYears.length) {
    const fp: unknown[] = [];
    const fc = spanYears.map((y) => { fp.push(`%${y}%`); return `${qi(sch.col.fitmentText as string)} LIKE ?`; });
    orParts.push(`(${fc.join(' OR ')})`);
    params.push(...fp);
  }
  if (!orParts.length) return null;
  return { sql: `(${orParts.join(' OR ')})`, params };
}

/** Longest query the search path will look at (see boundSearchQuery). */
export const MAX_SEARCH_QUERY_CHARS = 160;

/**
 * v1.2.8: bound the query before it reaches SQL. A 5,000-character paste, a
 * barcode scanner misfire or a `%`-laden string must never become seven
 * `LIKE '%…%'` scans over 202,918 rows. Real part queries are far shorter than
 * the cap, so behaviour for the shop is unchanged.
 */
export function boundSearchQuery(raw: string): string {
  return String(raw === null || raw === undefined ? '' : raw).trim().slice(0, MAX_SEARCH_QUERY_CHARS);
}

export async function searchCatalogueSemantic(query: string, opts: CatalogueSearchOptions = {}): Promise<CatalogueSearchResult> {
  // Bounded before ANY parsing or SQL (punctuation/unicode/length safe).
  query = boundSearchQuery(query);
  const rawParsed = parseCatalogueQuery(query);
  const opened = await openCatalogueDb();
  if (!opened) return { total: 0, items: [], parsed: rawParsed, appliedFilters: {}, chips: [] };
  const { db, schema: sch } = opened;
  // v1.2.5 hard contract: one call returns at most SEARCH_PAGE_MAX (30) rows.
  // Callers (Search screen, billing picker, lookups) can no longer ask for 100
  // — or for everything — because every extra row is a part row + compat rows
  // held in memory on a phone.
  const bounds = clampSearchPageBounds(opts.limit ?? SEARCH_PAGE_MAX, opts.offset ?? 0);
  const limit = bounds.limit;
  const offset = bounds.offset;

  // Known facet values (cached) let free text be mined for part brands/types.
  // v1.2.5: skipped entirely for a browse query (no text to mine) — opening the
  // catalogue with an empty box no longer triggers the facet scans at all.
  let known: CatalogueKnownValues = {};
  if ((query || '').trim()) {
    try {
      const f = await getCatalogueFacets();
      known = { partBrands: f.partBrands, types: f.types, vehicleBrands: f.vehicleBrands, models: f.models, fuels: f.fuels };
    } catch { /* text mining falls back to dictionary year/vehicle only */ }
  }
  const extraction = extractCatalogueTextFilters(query, known);
  const explicitInput: CatalogueFilterInput = {
    ...(opts.catalogueFilters || {}),
    ...(opts.type !== undefined ? { type: opts.type } : {}),
    ...(opts.partBrand !== undefined ? { partBrand: opts.partBrand } : {}),
    ...(opts.vehicleBrand !== undefined ? { vehicleBrand: opts.vehicleBrand } : {}),
    ...(opts.category !== undefined ? { category: opts.category } : {}),
    ...(opts.brand !== undefined ? { brand: opts.brand } : {}),
    ...(opts.make !== undefined ? { make: opts.make } : {}),
    ...(opts.model !== undefined ? { model: opts.model } : {}),
    ...(opts.year !== undefined ? { year: opts.year } : {}),
    ...(opts.yearFrom !== undefined ? { yearFrom: yearOptionNum(opts.yearFrom) } : {}),
    ...(opts.yearTo !== undefined ? { yearTo: yearOptionTo(opts.yearTo) } : {}),
    ...(opts.fuel !== undefined ? { fuel: opts.fuel } : {}),
  };
  const explicit = normalizeCatalogueFilters(explicitInput);
  const merged = resolveCatalogueFilters(explicit, extraction.filters, opts.dismissedParsedFilters || []);
  const filters = merged.filters;
  const parsed: ParsedQuery = { ...rawParsed, partTokens: extraction.partTokens };
  const empty: CatalogueSearchResult = { total: 0, items: [], parsed, appliedFilters: filters, chips: merged.chips };

  try {
    // Base SQL filters = explicit vehicle group + merged type/part-brand.
    const baseWhere: string[] = [];
    const baseParams: unknown[] = [];

    // Explicit vehicle-brand/model via compat (SQL), with fitment-text OR so
    // parts documented only in free text are not lost. AND across make+model.
    if (explicit.vehicleBrand || explicit.model) {
      const vParts: string[] = [];
      const vParams: unknown[] = [];
      if (sch.compat.exists && sch.compat.part && sch.compat.vehicle && sch.vehicles.exists && sch.col.id) {
        const conds: string[] = [];
        const cp: unknown[] = [];
        if (explicit.model && sch.vehicles.model) { conds.push(`v.${qi(sch.vehicles.model)} = ? COLLATE NOCASE`); cp.push(explicit.model); }
        if (explicit.vehicleBrand && sch.vehicles.make) {
          // All raw spellings of the canonical make (Hyundai / HYUNDAI / …).
          const mv = await makeVariantsInFor(db, sch, `v.${qi(sch.vehicles.make)}`, explicit.vehicleBrand);
          conds.push(mv.sql);
          cp.push(...mv.params);
        }
        if (conds.length) {
          const vid = sch.vehicles.id || 'rowid';
          vParts.push(`EXISTS (SELECT 1 FROM compat c JOIN vehicles v ON v.${qi(vid)} = c.${qi(sch.compat.vehicle as string)} WHERE c.${qi(sch.compat.part as string)} = parts.${qi(sch.col.id as string)} AND (${conds.join(' AND ')}))`);
          vParams.push(...cp);
        }
      }
      if (explicit.model && sch.col.fitmentText) { vParts.push(`${qi(sch.col.fitmentText)} LIKE ?`); vParams.push(`%${explicit.model}%`); }
      if (explicit.vehicleBrand && sch.col.fitmentText) { vParts.push(`${qi(sch.col.fitmentText)} LIKE ?`); vParams.push(`%${explicit.vehicleBrand}%`); }
      // Unknown fitment is not a mismatch: during TEXT search a vehicle
      // selection must never hide rows that carry no fitment data at all
      // (the UI labels them "Fitment not recorded"). Browse stays strict.
      // Only a genuine vehicle selection may widen to unknown-fitment rows: a
      // value that is not a known make/model in this catalogue (e.g. someone
      // filtering "vehicle brand" by a part brand) must still match nothing.
      let knownMake = false;
      if (explicit.vehicleBrand && sch.vehicles.exists && sch.vehicles.make) {
        try {
          const mv = await makeVariantsInFor(db, sch, qi(sch.vehicles.make), explicit.vehicleBrand);
          const hit = await db.getFirstAsync<{ x: number }>(
            `SELECT 1 AS x FROM vehicles WHERE ${mv.sql} LIMIT 1`,
            mv.params,
          );
          knownMake = !!hit;
        } catch { knownMake = false; }
      }
      const textSearch = (!opts.browseAll || !!(query || '').trim()) && (!!explicit.model || knownMake);
      if (textSearch && sch.col.fitmentText && sch.col.id) {
        const hasFitmentText = `(${qi(sch.col.fitmentText)} IS NOT NULL AND TRIM(${qi(sch.col.fitmentText)}) <> '')`;
        const hasCompat = sch.compat.exists && sch.compat.part
          ? `EXISTS (SELECT 1 FROM compat c WHERE c.${qi(sch.compat.part)} = parts.${qi(sch.col.id)})`
          : '0';
        vParts.push(`(NOT ${hasFitmentText} AND NOT ${hasCompat})`);
      }
      if (vParts.length) { baseWhere.push(`(${vParts.join(' OR ')})`); baseParams.push(...vParams); }
    }

    if (filters.type) {
      const cols = Array.from(new Set([sch.col.category, sch.col.type, sch.col.subcategory].filter(Boolean) as string[]));
      if (cols.length) {
        const wanted = [filters.type];
        // A canonical category ("Suspension & Steering") must match every raw
        // spelling that folds into it ("Suspension", "SUSP.", …).
        if ((CANONICAL_CATEGORIES as readonly string[]).includes(filters.type)) {
          const byCanonical = await rawCategoriesByCanonical(db, sch);
          for (const raw of byCanonical.get(filters.type) || []) if (!wanted.includes(raw)) wanted.push(raw);
        }
        baseWhere.push(`(${cols.map((c) => `${qi(c)} IN (${wanted.map(() => '?').join(',')}) COLLATE NOCASE`).join(' OR ')})`);
        for (let i = 0; i < cols.length; i++) baseParams.push(...wanted);
      }
    }
    if (filters.partBrand && sch.col.brand) {
      // Brand spellings vary by source ('MSGP', 'MARUTI-SUZUKI', 'Bosch Ltd').
      // The SQL prefilter matches any documented spelling of the canonical
      // brand; partMatchesFilters (JS) stays the authority.
      const col = qi(sch.col.brand);
      const flat = `REPLACE(REPLACE(REPLACE(REPLACE(LOWER(${col}),'-',''),' ',''),'_',''),'.','')`;
      const variants = brandSqlVariants(filters.partBrand);
      if (variants.length) {
        baseWhere.push(`(${flat} IN (${variants.map(() => '?').join(',')}))`);
        baseParams.push(...variants);
      } else {
        baseWhere.push(`${col} = ? COLLATE NOCASE`);
        baseParams.push(filters.partBrand);
      }
    }
    if (filters.fuel && sch.col.fuel) {
      // SQL prefilter = strict superset of the JS authority (partMatchesFilters
      // is the decider): parts.fuel match OR a compat/vehicle fuel match.
      // Parts with NO fuel anywhere fall out here too — intended (sparse data).
      const fuelOr: string[] = [`${qi(sch.col.fuel)} = ? COLLATE NOCASE`];
      const fuelParams: unknown[] = [filters.fuel];
      if (sch.compat.exists && sch.compat.part && sch.compat.vehicle && sch.vehicles.exists && sch.vehicles.fuel && sch.col.id) {
        const vid = sch.vehicles.id || 'rowid';
        fuelOr.push(`EXISTS (SELECT 1 FROM compat c JOIN vehicles v ON v.${qi(vid)} = c.${qi(sch.compat.vehicle)} WHERE c.${qi(sch.compat.part)} = parts.${qi(sch.col.id)} AND v.${qi(sch.vehicles.fuel)} = ? COLLATE NOCASE)`);
        fuelParams.push(filters.fuel);
      }
      baseWhere.push(`(${fuelOr.join(' OR ')})`);
      baseParams.push(...fuelParams);
    }

    const where: string[] = [...baseWhere];
    const params: unknown[] = [...baseParams];
    const yearCond = buildYearSqlCondition(sch, filters);
    if (yearCond) { where.push(yearCond.sql); params.push(...yearCond.params); }

    // No search text + browseAll: paginate the filtered catalogue in SQL.
    if (opts.browseAll && !(query || '').trim()) {
      const page = await browseAllPage(db, sch, where, params, limit, offset, opts, parsed, filters, merged.chips, opts.rerank);
      if (page) return page;
    }

    // ── v1.2.8 TIERED, INDEX-DRIVEN SEARCH (200k catalogue) ────────────────
    // Before touching FTS/LIKE, try the B-tree tiers: exact code → code prefix
    // → normalised name prefix → name token. Each is an indexed RANGE (see
    // buildTierQueries) so a typed code, a half-typed code and a word search
    // all answer without scanning 202k rows. Tiers are evaluated in order and
    // the resulting rank map is what the page ordering uses, so an exact hit
    // can never be pushed below a fuzzy one.
    let rows: RawPartRow[] = [];
    const tierRank = new Map<string, number>();
    const codeText = normCodeJs((query || '').trim());
    if ((query || '').trim().length >= 2) {
      try {
        const tiers = buildTierQueries(sch, query, partSelectList(sch), CANDIDATE_CAP);
        const tierRows: Array<{ tier: number; ids: string[] }> = [];
        const seenRow = new Set<string>();
        const idCol = sch.col.id ? qi(sch.col.id) : 'rowid';
        for (const t of tiers) {
          if (tierRows.length && t.tier >= 3 && tierRows.some((r) => r.ids.length >= CANDIDATE_CAP)) break;
          try {
            const tr = await db.getAllAsync<RawPartRow>(t.sql, t.params);
            const ids: string[] = [];
            for (const r of tr || []) {
              const id = asStr(r.id) || asStr(r[idCol as keyof RawPartRow] as unknown);
              if (!id) continue;
              ids.push(id);
              if (!seenRow.has(id) && rows.length < CANDIDATE_CAP) { rows.push(r); seenRow.add(id); }
            }
            if (ids.length) tierRows.push({ tier: t.tier, ids });
          } catch { /* a tier that fails just does not contribute */ }
        }
        for (const [id, tier] of tierRankMap(tierRows)) tierRank.set(id, tier);
      } catch { /* tiered search is best-effort; the FTS/LIKE path still runs */ }
    }

    const ftsQuery = sch.hasFts ? buildFtsQuery(parsed) : '';
    if (sch.hasFts && ftsQuery) {
      const ftsJoin = sch.ftsIdColumn
        ? `parts.${qi(sch.col.id || 'rowid')} = parts_fts.${qi(sch.ftsIdColumn)}`
        : 'parts.rowid = parts_fts.rowid';
      const sql = `SELECT ${partSelectList(sch)} FROM parts_fts JOIN parts ON ${ftsJoin}` +
        ` WHERE parts_fts MATCH ?${where.length ? ` AND ${where.join(' AND ')}` : ''} ORDER BY rank LIMIT ${CANDIDATE_CAP}`;
      try {
        const ftsRows = await db.getAllAsync<RawPartRow>(sql, [ftsQuery, ...params]);
        // Keep the tiered rows first (exact code hits must never be displaced),
        // then append FTS rows that the tiers did not already return.
        if (rows.length) {
          const seen = new Set(rows.map((r) => asStr(r.id)));
          for (const r of ftsRows || []) {
            const id = asStr(r.id);
            if (id && !seen.has(id) && rows.length < CANDIDATE_CAP) { rows.push(r); seen.add(id); }
          }
        } else {
          rows = ftsRows || [];
        }
      } catch {
        if (!rows.length) rows = [];
      }
    }
    if (!rows.length) {
      // LIKE fallback (no FTS table, empty FTS result, or FTS error): bounded
      // token AND across name/brand/OEM/part-number columns.
      const likeWhere = [...where];
      const likeParams = [...params];
      // v1.2.7: fitment text joins the searched columns. Compat covers only
      // ~24.7% of parts, so a "Swift pad" query MUST be able to match a pad
      // whose vehicle is written in its fitment text and nowhere else.
      const searchCols = [sch.col.name, sch.col.brand, sch.col.oem, sch.col.partNumber, sch.col.barcode, sch.col.hindiAlias, sch.col.fitmentText].filter(Boolean) as string[];
      // Bounded token count: three words is what a counter query ever needs.
      const tokens = (parsed.partTokens.length ? parsed.partTokens : tokenizeText(query)).slice(0, 4);
      for (const t of tokens) {
        if (searchCols.length) {
          likeWhere.push(`(${searchCols.map((c) => `${qi(c)} LIKE ?`).join(' OR ')})`);
          searchCols.forEach(() => likeParams.push(`%${t}%`));
        }
      }
      if (likeWhere.length) {
        try {
          rows = await db.getAllAsync<RawPartRow>(
            `SELECT ${partSelectList(sch)} FROM parts WHERE ${likeWhere.join(' AND ')} LIMIT ${CANDIDATE_CAP}`,
            likeParams,
          );
        } catch { rows = []; }
      }
    }

    // Fuzzy candidate pool: when strict FTS/LIKE-AND finds little (typos like
    // "brek"), widen to an OR pool over the same columns (+ vehicle compat)
    // and let the bounded JS re-ranker sort it out. Still LIMIT-capped.
    if (rows.length < 3 && (parsed.partTokens.length || rawParsed.vehicleModel || rawParsed.vehicleMake)) {
      const poolClauses: string[] = [];
      const poolParams: unknown[] = [];
      const poolCols = [sch.col.name, sch.col.brand, sch.col.oem, sch.col.partNumber, sch.col.barcode, sch.col.fitmentText].filter(Boolean) as string[];
      for (const t of parsed.partTokens.slice(0, 3)) {
        if (t.length < 3 || !poolCols.length) continue;
        poolClauses.push(`(${poolCols.map((c) => `${qi(c)} LIKE ?`).join(' OR ')})`);
        poolCols.forEach(() => poolParams.push(`%${t}%`));
      }
      if (rawParsed.vehicleModel && sch.col.fitmentText) {
        poolClauses.push(`${qi(sch.col.fitmentText)} LIKE ? COLLATE NOCASE`);
        poolParams.push(`%${rawParsed.vehicleModel}%`);
      }
      if ((rawParsed.vehicleModel || rawParsed.vehicleMake) && sch.compat.exists && sch.compat.part && sch.compat.vehicle && sch.vehicles.exists && sch.col.id) {
        const vconds: string[] = [];
        if (rawParsed.vehicleModel && sch.vehicles.model) { vconds.push(`v.${qi(sch.vehicles.model)} = ? COLLATE NOCASE`); poolParams.push(rawParsed.vehicleModel); }
        if (rawParsed.vehicleMake && sch.vehicles.make) { vconds.push(`v.${qi(sch.vehicles.make)} = ? COLLATE NOCASE`); poolParams.push(rawParsed.vehicleMake); }
        if (vconds.length) {
          const vid = sch.vehicles.id || 'rowid';
          poolClauses.push(`EXISTS (SELECT 1 FROM compat c JOIN vehicles v ON v.${qi(vid)} = c.${qi(sch.compat.vehicle)} WHERE c.${qi(sch.compat.part)} = parts.${qi(sch.col.id)} AND (${vconds.join(' AND ')}))`);
        }
      }
      if (poolClauses.length) {
        try {
          const poolRows = await db.getAllAsync<RawPartRow>(
            `SELECT ${partSelectList(sch)} FROM parts WHERE (${poolClauses.join(' OR ')})${where.length ? ` AND ${where.join(' AND ')}` : ''} LIMIT ${CANDIDATE_CAP}`,
            [...poolParams, ...params],
          );
          const seenIds = new Set(rows.map((r) => asStr(r.id)));
          for (const r of poolRows || []) {
            if (!seenIds.has(asStr(r.id))) { rows.push(r); seenIds.add(asStr(r.id)); }
          }
        } catch { /* pool is best-effort */ }
      }
    }

    // Rescue fetch: filters are active but SQL found nothing (e.g. year only
    // stated as a range inside fitment text, which the SQL prefilter cannot
    // see). Fetch the base-filtered candidate set (still capped) and let the
    // authoritative JS filter below decide.
    if (!rows.length && hasCatalogueFilters(filters)) {
      try {
        const rrows = await db.getAllAsync<RawPartRow>(
          `SELECT ${partSelectList(sch)} FROM parts${baseWhere.length ? ` WHERE ${baseWhere.join(' AND ')}` : ''} LIMIT ${CANDIDATE_CAP}`,
          baseParams,
        );
        rows = rrows || [];
      } catch { /* best-effort */ }
    }

    let parts = rows.map(mapPartRow);
    // Compact code typed without separators ("bp1001" for "BP-1001"): the LIKE
    // pass cannot match across the hyphen, so fall back to the same normalised
    // exact lookup the scanner uses. Only when nothing else was found.
    if (isCodeQuery(query) && !parts.length) {
      const hits = await exactLookupWith(db, sch, query).catch(() => []);
      if (hits.length) parts = hits.map((h) => h.part);
    }
    await enrichFitment(db, sch, parts);

    // Exact-code pinning (Feature: search shortcuts). A hyphenated OEM such as
    // "55810-63J00" tokenizes into two tokens, so isCodeLike alone missed it and
    // the text ranker dropped the row. isCodeQuery() covers separated codes.
    const exactCode = (rawParsed.isCodeLike || isCodeQuery(query)) ? normalizePartCode((query || '').trim()) : '';
    let ranked = rankCatalogueParts(parsed, parts, { exactCode, inStockKeys: opts.inStockKeys, vehicleModel: filters.model || parsed.vehicleModel, vehicleMake: filters.vehicleBrand || parsed.vehicleMake });
    // Browse mode (filters only, no text): ranking has nothing to score —
    // return the filtered rows as-is instead of an empty result.
    // Tier hits must survive ranking: when SQL found rows by an indexed tier the
    // ranker cannot score (a half-typed code, for example), show them in tier
    // order instead of dropping the page.
    if (!ranked.length && parts.length && tierRank.size) {
      ranked = parts.map((part) => ({
        part,
        score: 1,
        reasons: whyMatchedReasons({ prefixCode: tierRank.get(part.id) === 1 || tierRank.get(part.id) === 2 ? codeText : undefined }),
        inStockLabel: opts.inStockKeys && [part.oem, part.partNumber, part.barcode].map(normalizePartCode).some((k) => k && opts.inStockKeys!.has(k)) ? 'In stock' : null,
      }));
    }
    if (!parsed.partTokens.length && !exactCode && !ranked.length && parts.length) {
      ranked = parts.map((part) => ({
        part,
        score: 1,
        reasons: ['Catalogue'],
        inStockLabel: opts.inStockKeys && [part.oem, part.partNumber, part.barcode].map(normalizePartCode).some((k) => k && opts.inStockKeys!.has(k)) ? 'In stock' : null,
      }));
    }

    // ── v1.2.7 SEARCH PROTOCOL ────────────────────────────────────────────
    // Words parsed OUT OF THE QUERY (vehicle make/model, brand) are a RANKING
    // BOOST, never a hard gate. Only filters the user actually tapped
    // (`explicit`) may narrow the result set — that is what made “Swift pad”
    // return ZERO: the parsed vehicle became an AND filter and the sparse
    // compat table (~24.7%) hid every pad documented only in fitment text.
    const notes: string[] = [];
    const gateFilters: CatalogueFilterState = { ...explicit };
    const textDerived = merged.chips.filter((c) => c.source === 'text').map((c) => String(c.value || ''));
    if (textDerived.length) {
      notes.push(`“${textDerived.join('”, “')}” from your words is used to rank, not to filter.`);
    }
    if (hasCatalogueFilters(gateFilters)) {
      // Explicit filters stay strict, but unknown-fitment rows are still shown
      // during TEXT search (the UI labels them “Fitment not recorded”).
      const gated = ranked.filter((r) => partMatchesFilters(r.part, gateFilters, { allowUnknownFitment: true }));
      ranked = gated;
      // A tapped filter is a promise: it is never silently relaxed (that would
      // show a Swift owner Kia parts). We explain the empty state instead of
      // dead-ending, and the chips stay visible so one tap clears it.
      if (!ranked.length && (query || '').trim()) {
        const tapped = merged.chips.filter((c) => c.source !== 'text').map((c) => String(c.value || ''));
        notes.push(
          tapped.length
            ? `No part matched “${query.trim()}” with your ${tapped.join(' + ')} filter — clear it to search the whole catalogue.`
            : `No part matched “${query.trim()}”.`,
        );
      }
    }

    // PART-TYPE GATE (mandatory): if the words name a part type (“pad”,
    // “oil filter”, “mounting”), results must be that type. If nothing is that
    // type, fall back to the best text matches and SAY so — never a dead 0.
    const typeGate: PartTypeGate | null = partTypeGate(query || '');
    if (typeGate && ranked.length) {
      const typed = ranked.filter((r) => partMatchesTypeGate(r.part, typeGate));
      if (typed.length) ranked = typed;
      else notes.push(`Nothing in the catalogue is filed as “${typeGate.type}” for those words — showing the closest parts instead.`);
    }

    // v1.2.5: cut ONE page (≤30 rows) out of the ranked pool and do all the
    // remaining work — embedding rerank + shop-price annotation — on that page
    // only. Previously the rerank hook and the annotation loop ran over the
    // whole 400-row candidate pool on every keystroke.
    // Tier ordering (exact code > code prefix > name prefix > token > fuzzy):
    // a stable sort on the tier the row actually came from, so the page order
    // is the documented protocol even when several tiers matched one row.
    if (tierRank.size) {
      const withTier = ranked.map((r, i) => ({ r, i, tier: tierRank.get(r.part.id) ?? 9 }));
      withTier.sort((a, b) => a.tier - b.tier || a.i - b.i);
      ranked = withTier.map((x) => x.r);
    }
    let pageItems: ScoredPart[] = ranked.slice(offset, offset + limit);
    // Feature 6 rerank hook (best-effort): embeddings reorder only within
    // Search v2 buckets; any failure keeps the Search v2 order.
    if (opts.rerank) {
      try { pageItems = opts.rerank(pageItems); } catch { /* keep Search v2 order */ }
    }

    // SHOP PRICE OVERRIDE: annotate page parts that are also in local inventory
    // with the shop's own price (inventory price always beats the catalogue
    // price in every UI that shows both).
    if (opts.inventoryByCode && opts.inventoryByCode.size) {
      for (const r of pageItems) {
        // v1.2.8: every row explains itself from the ACTUAL match. `reasons` is
        // always an array (audit regression: a row without reasons crashed the
        // list) and the tier that produced the row is stated plainly.
        const tier = tierRank.get(r.part.id);
        r.reasons = whyMatchedReasons({
          exactCode: tier === 1 ? codeText : undefined,
          prefixCode: tier === 2 ? codeText : undefined,
          nameToken: tier === 4 ? (query || '').trim().split(/\s+/).find((t) => t.length >= 3) : undefined,
          category: tier === 3 ? r.part.category || undefined : undefined,
          existing: Array.isArray(r.reasons) ? r.reasons : [],
        });
        const codes = [r.part.oem, r.part.partNumber, r.part.barcode].map(normalizePartCode).filter(Boolean);
        for (const c of codes) {
          const hit = opts.inventoryByCode.get(c);
          if (hit) {
            r.inventoryPrice = hit.sellingPrice;
            r.inventoryQty = hit.qty;
            r.inventoryItemId = hit.itemId;
            break;
          }
        }
        if (r.inventoryItemId && !r.inStockLabel) r.inStockLabel = 'In stock';
      }
    }

    // totalIsCandidatePool: a text query ranks a bounded pool (≤200 rows), so
    // `total` is the size of that pool — NOT a claim about the 106k-row
    // catalogue. The UI labels it honestly ("top matches") instead of
    // pretending it scanned everything.
    return {
      total: ranked.length, totalIsCandidatePool: true, items: pageItems, parsed,
      appliedFilters: filters, chips: merged.chips, notes,
    };
  } catch {
    return empty;
  }
}

let catRawCache: Map<string, string[]> | null = null;
/** Hard cap on distinct raw spellings read for the canonical-category map. */
export const CATEGORY_SPELLING_CAP = 400;

/** Raw category spellings per canonical bucket (cached; cleared on swap). */
async function rawCategoriesByCanonical(db: CatalogueDbLike, sch: SchemaMap): Promise<Map<string, string[]>> {
  if (catRawCache) return catRawCache;
  const out = new Map<string, string[]>();
  if (!sch.col.category) { catRawCache = out; return out; }
  try {
    const col = qi(sch.col.category);
    const rows = await db.getAllAsync<{ v: string | null }>(
      // Bounded: a merged 202k catalogue has a few hundred distinct category
      // spellings at most; the cap keeps this off the "unbounded read" path.
      `SELECT DISTINCT ${col} AS v FROM parts WHERE ${col} IS NOT NULL AND ${col} <> '' LIMIT ${CATEGORY_SPELLING_CAP}`,
    );
    for (const r of rows || []) {
      const raw = asStr(r.v);
      if (!raw) continue;
      const key = canonicalCategory(raw);
      const list = out.get(key) || [];
      list.push(raw);
      out.set(key, list);
    }
  } catch { /* best effort */ }
  catRawCache = out;
  return out;
}

// ── Data quality + chip derivation (v1.2.1+) ────────────────────────────────
export interface CategoryQuality {
  total: number;
  otherVerify: number;
  otherVerifyPct: number;
  line: string;
  byCanonical: Record<string, number>;
}

/**
 * How much of the catalogue could not be confidently categorised. The owner
 * uses this to verify rows later — those parts are never deleted and stay
 * findable by exact code/name search.
 */
export async function getCategoryQuality(): Promise<CategoryQuality> {
  const opened = await openCatalogueDb();
  const empty: CategoryQuality = { total: 0, otherVerify: 0, otherVerifyPct: 0, line: 'Catalogue not ready.', byCanonical: {} };
  if (!opened) return empty;
  const db = opened.db;
  const sch = opened.schema;
  if (!sch.col.category) return empty;
  const col = qi(sch.col.category);
  try {
    const rows = await db.getAllAsync<{ v: string | null; n: number }>(
      `SELECT ${col} AS v, COUNT(*) AS n FROM parts GROUP BY ${col}`,
    );
    const byCanonical: Record<string, number> = {};
    let total = 0;
    for (const r of rows || []) {
      const n = Number(r.n) || 0;
      const key = canonicalCategory(asStr(r.v));
      byCanonical[key] = (byCanonical[key] || 0) + n;
      total += n;
    }
    const otherVerify = byCanonical[OTHER_VERIFY] || 0;
    const pct = total ? Math.round((otherVerify / total) * 1000) / 10 : 0;
    return {
      total,
      otherVerify,
      otherVerifyPct: pct,
      line: `${OTHER_VERIFY}: ${otherVerify.toLocaleString()} of ${total.toLocaleString()} parts (${pct}%) — hidden from browsing, still searchable by code/name`,
      byCanonical,
    };
  } catch {
    return empty;
  }
}

/** Canonical category → row count, Other-Verify excluded (browse/filter chips). */
export async function getCanonicalCategoryCounts(): Promise<BrowseOption[]> {
  const q = await getCategoryQuality();
  return categoryQuality(q.byCanonical, q.total)
    .filter((r) => r.canonical !== OTHER_VERIFY)
    .map((r) => ({ value: r.canonical, count: r.count }));
}

let chipCache: { models: BrowseOption[]; types: BrowseOption[] } | null = null;

/**
 * One-tap chips derived from REAL catalogue frequencies (never hardcoded):
 *   * models = distinct parts per vehicle model through the compat join;
 *   * part types = parts whose name/hindi alias contains a synonym-dictionary
 *     term (the same terms the chips feed back into Search v2).
 * Cached; a catalogue swap clears it.
 */
export async function getTopChips(limit = 8): Promise<{ models: BrowseOption[]; types: BrowseOption[] }> {
  if (chipCache) return chipCache;
  const opened = await openCatalogueDb();
  if (!opened) return { models: [], types: [] };
  const db = opened.db;
  const sch = opened.schema;
  const models: BrowseOption[] = [];
  if (sch.vehicles.exists && sch.vehicles.model && sch.compat.exists && sch.compat.part && sch.compat.vehicle) {
    try {
      const modelCol = qi(sch.vehicles.model as string);
      const rows = await db.getAllAsync<{ v: string | null; n: number }>(
        `SELECT v.${modelCol} AS v, COUNT(DISTINCT c.${qi(sch.compat.part as string)}) AS n `
        + `FROM vehicles v JOIN compat c ON c.${qi(sch.compat.vehicle as string)} = v.${qi(sch.vehicles.id || 'id')} `
        + `WHERE v.${modelCol} IS NOT NULL AND TRIM(v.${modelCol}) <> '' GROUP BY v.${modelCol}`,
      );
      const counts: Record<string, number> = {};
      for (const r of rows || []) counts[asStr(r.v)] = Number(r.n) || 0;
      topModelChips(counts, limit).forEach((c) => models.push({ value: c.label, count: c.count }));
    } catch { /* chips are best-effort */ }
  }
  const types: BrowseOption[] = [];
  if (sch.col.name) {
    const counts: Record<string, number> = {};
    for (const term of availableQuickPartTypes()) {
      try {
        const like = `%${term}%`;
        const aliasCol = sch.col.hindiAlias ? ` OR ${qi(sch.col.hindiAlias)} LIKE ?` : '';
        const params: unknown[] = aliasCol ? [like, like] : [like];
        const row = await db.getFirstAsync<{ n: number }>(
          `SELECT COUNT(*) AS n FROM parts WHERE (${qi(sch.col.name)} LIKE ? COLLATE NOCASE${aliasCol})`, params,
        );
        counts[term] = Math.max(0, Number(row && row.n) || 0);
      } catch { counts[term] = 0; }
    }
    topTypeChips(counts, limit).forEach((c) => types.push({ value: c.label, count: c.count }));
  }
  chipCache = { models, types };
  return chipCache;
}

// ── Catalogue stamp (Feature 6 sidecar invalidation key) ─────────────────────
/**
 * Content stamp over the parts table (id ASC order — the same order the
 * vector sidecar rows are stored in). The sidecar manifest carries the stamp
 * it was generated for; a mismatch means the catalogue changed and the
 * sidecar is refused. Returns an empty stamp when the catalogue is not ready.
 */
/**
 * Catalogue stamp (sidecar invalidation key) over rows ordered by id ASC.
 *
 * v1.2.5: computed in BOUNDED CHUNKS (LIMIT/OFFSET of `chunk` rows) with a
 * streaming FNV-1a, so this never materialises the whole catalogue. Before,
 * it did `SELECT … FROM parts ORDER BY id` with no LIMIT — 106,227 part rows
 * plus an id array in one JS array, on the path that also started the
 * embedding provider. `ids` is only collected when the caller asks
 * (includeIds), i.e. when embeddings are explicitly switched on.
 */
export async function getCatalogueStamp(
  opts: { includeIds?: boolean; chunk?: number } = {},
): Promise<{ stamp: string; ids: string[] }> {
  const opened = await openCatalogueDb();
  if (!opened) return { stamp: '', ids: [] };
  const { db, schema: sch } = opened;
  const f = (col: string | null, aliasName: string) =>
    col ? `parts.${qi(col)} AS ${qi(aliasName)}` : `'' AS ${qi(aliasName)}`;
  const idExpr = sch.col.id ? `parts.${qi(sch.col.id)}` : 'parts.rowid';
  const chunkSize = Math.max(100, Math.min(5000, Math.floor(Number(opts.chunk) || 2000)));
  try {
    const builder = new CatalogueStampBuilder();
    const ids: string[] = [];
    let offset = 0;
    for (;;) {
      const rows = await db.getAllAsync<RawPartRow>(
        `SELECT ${idExpr} AS id, ${f(sch.col.name, 'name')}, ${f(sch.col.brand, 'brand')}, ${f(sch.col.category, 'category')}, ${f(sch.col.type, 'sel_type')}, ${f(sch.col.oem, 'oem')}, ${f(sch.col.partNumber, 'part_number')} FROM parts ORDER BY ${idExpr} ASC LIMIT ? OFFSET ?`,
        [chunkSize, offset],
      );
      const page = rows || [];
      if (!page.length) break;
      const docs: CatalogueDocFields[] = page.map((r) => ({
        id: asStr(r.id),
        name: asStr(r.name),
        brand: asStr(r.brand),
        category: asStr(r.category),
        type: asStr(r.sel_type),
        oem: asStr(r.oem),
        partNumber: asStr(r.part_number),
      }));
      builder.add(docs);
      if (opts.includeIds) for (const d of docs) ids.push(d.id);
      offset += page.length;
      if (page.length < chunkSize) break;
    }
    return { stamp: builder.hex(), ids };
  } catch {
    return { stamp: '', ids: [] };
  }
}

// ── Vehicle-first browse: Make → Model → Year → Category (v1.2.1+) ───────────
// Every option and count comes from live queries over the injected catalogue —
// no hardcoded totals anywhere. Options with zero parts are pruned, so the
// cascade can only offer choices that actually exist. Results are cached per
// selection and the cache is dropped whenever the catalogue handle changes.

export interface BrowseSelection {
  make?: string;
  model?: string;
  year?: number;
}

function browseCached(key: string): BrowseOption[] | undefined {
  return browseCache?.get(key);
}
function browseStore(key: string, options: BrowseOption[]): BrowseOption[] {
  if (!browseCache) browseCache = new Map();
  browseCache.set(key, options);
  return options;
}
/** Test/owner hook: force the next cascade step to re-query. */
export function clearBrowseCache(): void {
  browseCache = null;
}

/**
 * v1.2.8: a canonical make must match every raw spelling the six merged feeds
 * use ("Hyundai", "HYUNDAI", "Hyundai Motor India"). The static alias table is
 * extended with the RAW spellings that actually exist in this catalogue (taken
 * from the fingerprint-keyed counts cache, so it is free after the first open),
 * giving an exact parameterised `IN (…)` list — no LIKE scan, no over-matching.
 */
function makeVariantsIn(colExpr: string, make: string): { sql: string; params: string[] } {
  const list = (makeSqlVariants(make).length ? makeSqlVariants(make) : [make]).filter(Boolean);
  // COLLATE goes on the COLUMN, not after the IN list (SQLite syntax).
  return { sql: `${colExpr} COLLATE NOCASE IN (${list.map(() => '?').join(',')})`, params: list };
}

/** Same as makeVariantsIn, but covers the raw spellings present in THIS DB. */
async function makeVariantsInFor(
  db: CatalogueDbLike,
  sch: SchemaMap,
  colExpr: string,
  make: string,
): Promise<{ sql: string; params: string[] }> {
  const base = makeVariantsIn(colExpr, make).params;
  const merged = [...base];
  try {
    const counts = getCountsSnapshot().counts || await getCatalogueCounts(db, sch, {
      canonCategory: canonicalCategory, canonBrand: canonicalBrand, canonMake: canonicalMake,
    });
    const canon = canonicalMake(make);
    const raw = counts && counts.makeSpellings ? counts.makeSpellings[canon] || [] : [];
    for (const r of raw) if (r && !merged.includes(r)) merged.push(r);
  } catch { /* static variants still work */ }
  return { sql: `${colExpr} COLLATE NOCASE IN (${merged.map(() => '?').join(',')})`, params: merged };
}

async function cascadeReady(): Promise<{ db: CatalogueDbLike; sch: SchemaMap } | null> {
  const opened = await openCatalogueDb();
  if (!opened) return null;
  const sch = opened.schema;
  if (!sch.vehicles.exists || !sch.vehicles.make || !sch.compat.exists || !sch.compat.part || !sch.compat.vehicle) return null;
  return { db: opened.db, sch };
}

/** Makes that actually have parts (count = distinct catalogue parts). */
export async function getBrowseMakes(): Promise<BrowseOption[]> {
  const key = 'makes';
  const hit = browseCached(key);
  if (hit) return hit;
  const opened = await cascadeReady();
  if (!opened) return [];
  // v1.2.8: the picker opens instantly from the fingerprint-keyed counts cache
  // (computed once, in the background, on first open) instead of re-running the
  // compat→vehicles GROUP BY over 85,959 rows on every open.
  try {
    const cached = await getCatalogueCounts(opened.db, opened.sch, {
      canonCategory: canonicalCategory, canonBrand: canonicalBrand, canonMake: canonicalMake,
    });
    if (cached && cached.makes && cached.makes.length) {
      return browseStore(key, sortOptions(pruneEmpty(cached.makes.map((m) => ({ value: m.value, count: m.count })))));
    }
  } catch { /* fall through to the live query */ }
  const { db, sch } = opened;
  const makeCol = qi(sch.vehicles.make as string);
  const partCol = qi(sch.compat.part as string);
  const vehCol = qi(sch.compat.vehicle as string);
  try {
    const rows = await db.getAllAsync<{ value: string | null; n: number }>(
      `SELECT v.${makeCol} AS value, COUNT(DISTINCT c.${partCol}) AS n `
      + `FROM vehicles v JOIN compat c ON c.${vehCol} = v.${qi(sch.vehicles.id || 'id')} `
      + `WHERE v.${makeCol} IS NOT NULL AND TRIM(v.${makeCol}) <> '' GROUP BY v.${makeCol}`,
    );
    // Fold every raw spelling into its canonical make (one chip per real make).
    const folded = new Map<string, number>();
    for (const r of rows || []) {
      const raw = asStr(r.value);
      if (!raw) continue;
      const c = canonicalMake(raw) || raw;
      folded.set(c, (folded.get(c) || 0) + (Number(r.n) || 0));
    }
    return browseStore(key, sortOptions(pruneEmpty([...folded.entries()].map(([value, count]) => ({ value, count })))));
  } catch {
    return [];
  }
}

/** Models for a make (year optionally narrows). */
export async function getBrowseModels(make: string, year?: number): Promise<BrowseOption[]> {
  const m = (make || '').trim();
  if (!m) return [];
  const yr = year && Number.isFinite(year) ? Math.floor(year) : null;
  const key = `models:${m.toLowerCase()}:${yr ?? ''}`;
  const hit = browseCached(key);
  if (hit) return hit;
  const opened = await cascadeReady();
  if (!opened) return [];
  // v1.2.8: an unfiltered model list comes straight from the counts cache.
  if (yr === null) {
    try {
      const cached = await getCatalogueCounts(opened.db, opened.sch, {
        canonCategory: canonicalCategory, canonBrand: canonicalBrand, canonMake: canonicalMake,
      });
      const canon = canonicalMake(m);
      const models = cached && cached.modelsByMake ? cached.modelsByMake[canon] || cached.modelsByMake[m] : null;
      if (models && models.length) {
        return browseStore(key, sortOptions(pruneEmpty(models.map((x) => ({ value: x.value, count: x.count })))));
      }
    } catch { /* fall through to the live query */ }
  }
  const { db, sch } = opened;
  const makeCol = qi(sch.vehicles.make as string);
  const modelCol = qi(sch.vehicles.model as string);
  const partCol = qi(sch.compat.part as string);
  const vehCol = qi(sch.compat.vehicle as string);
  const datePred = sch.vehicles.yearFrom && sch.vehicles.yearTo
    ? ` AND (? IS NULL OR ((v.${qi(sch.vehicles.yearFrom)} IS NULL OR v.${qi(sch.vehicles.yearFrom)} = 0 OR v.${qi(sch.vehicles.yearFrom)} <= ?) `
      + `AND (v.${qi(sch.vehicles.yearTo)} IS NULL OR v.${qi(sch.vehicles.yearTo)} = 0 OR v.${qi(sch.vehicles.yearTo)} >= ?)))`
    : '';
  try {
    const mv = await makeVariantsInFor(db, sch, `v.${makeCol}`, m);
    const sql = `SELECT v.${modelCol} AS value, COUNT(DISTINCT c.${partCol}) AS n `
      + `FROM vehicles v JOIN compat c ON c.${vehCol} = v.${qi(sch.vehicles.id || 'id')} `
      + `WHERE ${mv.sql} AND v.${modelCol} IS NOT NULL AND TRIM(v.${modelCol}) <> ''${datePred} `
      + `GROUP BY v.${modelCol}`;
    const params: Array<string | number | null> = datePred ? [...mv.params, yr, yr, yr] : [...mv.params];
    const rows = await db.getAllAsync<{ value: string | null; n: number }>(sql, params);
    return browseStore(key, sortOptions(pruneEmpty((rows || []).map((r) => ({ value: asStr(r.value), count: Number(r.n) || 0 })))));
  } catch {
    return [];
  }
}

/** Years for a make (+ model). Counts are not computed per year (not cheap on
 *  a 100k-row catalogue) — the UI shows the year chips without a number. */
export async function getBrowseYears(make: string, model?: string): Promise<BrowseOption[]> {
  const m = (make || '').trim();
  if (!m) return [];
  const md = (model || '').trim();
  const key = `years:${m.toLowerCase()}:${md.toLowerCase()}`;
  const hit = browseCached(key);
  if (hit) return hit;
  const opened = await cascadeReady();
  if (!opened) return [];
  const { db, sch } = opened;
  if (!sch.vehicles.yearFrom || !sch.vehicles.yearTo) return [];
  const makeCol = qi(sch.vehicles.make as string);
  const modelCol = qi(sch.vehicles.model as string);
  const yf = qi(sch.vehicles.yearFrom);
  const yt = qi(sch.vehicles.yearTo);
  const partCol = qi(sch.compat.part as string);
  const vehCol = qi(sch.compat.vehicle as string);
  try {
    const mv = await makeVariantsInFor(db, sch, `v.${makeCol}`, m);
    const sql = `SELECT v.${yf} AS f, v.${yt} AS t FROM vehicles v `
      + `WHERE ${mv.sql}${md ? ` AND v.${modelCol} = ?` : ''} `
      + `AND EXISTS (SELECT 1 FROM compat c WHERE c.${vehCol} = v.${qi(sch.vehicles.id || 'id')}) `
      + `AND v.${yf} IS NOT NULL AND v.${yt} IS NOT NULL AND v.${yf} > 0 AND v.${yt} >= v.${yf} `;
    const rows = await db.getAllAsync<{ f: number; t: number }>(sql, md ? [...mv.params, md] : [...mv.params]);
    const years = expandYearRanges((rows || []).map((r) => ({ from: Number(r.f), to: Number(r.t) })));
    return browseStore(key, years.map((y) => ({ value: String(y), count: 0 })));
  } catch {
    return [];
  }
}

/** Categories that exist for the current vehicle selection (with part counts). */
export async function getBrowseCategories(sel: BrowseSelection = {}): Promise<BrowseOption[]> {
  const opened = await cascadeReady();
  if (!opened) return [];
  const { db, sch } = opened;
  const catCol = sch.col.category;
  if (!catCol) return [];
  const make = (sel.make || '').trim();
  const model = (sel.model || '').trim();
  const yr = sel.year && Number.isFinite(sel.year) ? Math.floor(sel.year) : null;
  const key = `cats:${make.toLowerCase()}:${model.toLowerCase()}:${yr ?? ''}`;
  const hit = browseCached(key);
  if (hit) return hit;
  const partIdCol = qi(sch.col.id || 'id');
  const partCol = qi(sch.compat.part as string);
  const vehCol = qi(sch.compat.vehicle as string);
  const datePred = yr && sch.vehicles.yearFrom && sch.vehicles.yearTo
    ? ` AND ((v.${qi(sch.vehicles.yearFrom)} IS NULL OR v.${qi(sch.vehicles.yearFrom)} = 0 OR v.${qi(sch.vehicles.yearFrom)} <= ?) `
      + `AND (v.${qi(sch.vehicles.yearTo)} IS NULL OR v.${qi(sch.vehicles.yearTo)} = 0 OR v.${qi(sch.vehicles.yearTo)} >= ?))`
    : '';
  const where: string[] = [];
  const params: Array<string | number> = [];
  if (datePred) { params.push(yr as number, yr as number); }
  if (make) {
    // Every raw spelling of the canonical make (merged feeds).
    const mv = await makeVariantsInFor(db, sch, `v.${qi(sch.vehicles.make as string)}`, make);
    where.push(mv.sql);
    params.push(...mv.params);
  }
  if (model) { where.push(`v.${qi(sch.vehicles.model as string)} = ?`); params.push(model); }
  const sql = `SELECT p.${qi(catCol)} AS value, COUNT(DISTINCT p.${partIdCol}) AS n `
    + `FROM parts p JOIN compat c ON c.${partCol} = p.${partIdCol} `
    + `JOIN vehicles v ON v.${qi(sch.vehicles.id || 'id')} = c.${vehCol} `
    + `WHERE p.${qi(catCol)} IS NOT NULL AND TRIM(p.${qi(catCol)}) <> ''${datePred ? datePred.replace(/ AND /, ' AND ') : ''}${where.length ? ` AND ${where.join(' AND ')}` : ''} `
    + `GROUP BY p.${qi(catCol)}`;
  try {
    const rows = await db.getAllAsync<{ value: string | null; n: number }>(sql, params);
    return browseStore(key, sortOptions(pruneEmpty((rows || []).map((r) => ({ value: asStr(r.value), count: Number(r.n) || 0 })))));
  } catch {
    return [];
  }
}

// ── Facets ────────────────────────────────────────────────────────────────────
export interface CatalogueFacets {
  categories: string[];
  /** Distinct part types (category + type + subcategory columns, merged). */
  types: string[];
  brands: string[];
  /** Alias of brands — the PART brand values (parts.brand/manufacturer). */
  partBrands: string[];
  makes: string[];
  /** Alias of makes — the VEHICLE brand values (vehicles.make). */
  vehicleBrands: string[];
  models: string[];
  /** Distinct years derived from vehicle/compat year data + fitment text. */
  years: number[];
  /** Distinct fuel values recorded on parts (sparse; empty when absent). */
  fuels: string[];
  /** v1.2.6: origin buckets actually present ('Genuine OEM' / 'Aftermarket').
   *  Empty when the catalogue has no brand_type column or no recognised value
   *  — the Origin filter then stays hidden instead of offering dead chips. */
  origins?: string[];
}

export async function getCatalogueFacets(): Promise<CatalogueFacets> {
  const empty: CatalogueFacets = { categories: [], types: [], brands: [], partBrands: [], makes: [], vehicleBrands: [], models: [], years: [], fuels: [] };
  if (facetsCache) return facetsCache;
  // Persisted facets (optimization 4): the DISTINCT scans run once per
  // catalogue file, then restore instantly on later launches/chip opens.
  // Keyed by bundle marker + row count so a swapped asset recomputes.
  try {
    const st0 = getCatalogueStatus();
    const openedForFp = st0.stage === 'ready' ? await openCatalogueDb() : null;
    const fp = openedForFp ? await catalogueFingerprint(openedForFp.db, openedForFp.schema).catch(() => '') : '';
    if (fp || st0.marker) {
      const saved = await getSetting(FACETS_PERSIST_KEY, '').catch(() => '');
      if (saved) {
        const parsed = JSON.parse(saved);
        // v1.2.8: the persisted facets are keyed by the CONTENT fingerprint, so
        // injecting a different catalogue (same file marker, different rows)
        // can never restore the old chips/counts.
        const fpOk = fp ? parsed && parsed.fp === fp : parsed && parsed.marker === st0.marker && parsed.count === st0.count;
        if (parsed && fpOk && parsed.facets) {
          facetsCache = parsed.facets as CatalogueFacets;
          return facetsCache;
        }
      }
    }
  } catch { /* fall through to the live computation */ }
  const opened = await openCatalogueDb();
  if (!opened) return empty;
  const { db, schema: sch } = opened;
  const distinct = async (table: string, col: string | null, limit = 300): Promise<string[]> => {
    if (!col) return [];
    try {
      const rows = await db.getAllAsync<{ v: string }>(
        `SELECT DISTINCT ${qi(col)} AS v FROM ${qi(table)} WHERE ${qi(col)} IS NOT NULL AND ${qi(col)} <> '' ORDER BY 1 LIMIT ${limit}`,
      );
      return (rows || []).map((r) => String(r.v || '')).filter(Boolean);
    } catch { return []; }
  };
  // v1.2.1+: every raw category (MSGP + Long Long + Sunny spellings) folds into
  // the 18 canonical buckets. Other-Verify is HIDDEN from filter lists, but its
  // parts stay searchable by code/name and are counted in the quality line.
  const rawCategories = await distinct('parts', sch.col.category);
  const categories = visibleCategories(rawCategories);
  const brands = Array.from(new Set((await distinct('parts', sch.col.brand)).map(canonicalBrand))).filter(Boolean);
  const makes = await distinct('vehicles', sch.vehicles.make);
  const models = await distinct('vehicles', sch.vehicles.model);
  const typeSet = new Set<string>();
  categories.forEach((v) => typeSet.add(v));
  // The TYPE filter still offers the raw (non-hidden) type words a shop
  // recognises — "Wipers", "Ignition" — because those are real part types,
  // while the CATEGORY chips use the 18 canonical buckets.
  rawCategories.filter((v) => !isOtherVerify(v)).forEach((v) => typeSet.add(v));
  (await distinct('parts', sch.col.type)).forEach((v) => typeSet.add(v));
  (await distinct('parts', sch.col.subcategory)).forEach((v) => typeSet.add(v));
  // Raw values that only ever map to the hidden bucket are dropped from the
  // TYPE filter too (a shop must never see "Upgrades" as a chip).
  const types = Array.from(typeSet).filter((v) => !isOtherVerify(v)).sort((a, b) => a.localeCompare(b));

  // Years: expand every distinct vehicle/compat year value, plus a bounded
  // sample of fitment text (89k-row scan avoided).
  const yearSet = new Set<number>();
  const expand = (r: YearRange | null) => {
    if (!r) return;
    const from = r.yearFrom ?? 1980;
    const to = r.yearTo ?? 2030;
    if (to < from || to - from > 80) return;
    for (let y = from; y <= to; y++) if (y >= 1950 && y <= 2035) yearSet.add(y);
  };
  const collectYearValues = async (table: string, col: string | null) => {
    for (const v of await distinct(table, col, 500)) expand(parseYearRange(v));
  };
  await collectYearValues('vehicles', sch.vehicles.year);
  await collectYearValues('vehicles', sch.vehicles.yearFrom);
  await collectYearValues('vehicles', sch.vehicles.yearTo);
  await collectYearValues('compat', sch.compat.year);
  await collectYearValues('compat', sch.compat.yearFrom);
  await collectYearValues('compat', sch.compat.yearTo);
  if (sch.col.fitmentText) {
    try {
      const rows = await db.getAllAsync<{ v: string }>(
        `SELECT DISTINCT ${qi(sch.col.fitmentText)} AS v FROM parts WHERE ${qi(sch.col.fitmentText)} IS NOT NULL AND ${qi(sch.col.fitmentText)} <> '' LIMIT 1000`,
      );
      for (const r of rows || []) for (const yr of extractYearRangesFromText(String(r.v || ''))) expand(yr);
    } catch { /* fitment sample is best-effort */ }
  }
  const years = Array.from(yearSet).sort((a, b) => a - b);

  const fuels = sch.col.fuel ? await distinct('parts', sch.col.fuel, 50) : [];
  // v1.2.6: origin buckets from parts.brand_type_guess (only real values).
  const origins: string[] = [];
  if (sch.col.origin) {
    try {
      const rows = await db.getAllAsync<{ v: string }>(
        `SELECT DISTINCT ${qi(sch.col.origin)} AS v FROM parts WHERE ${qi(sch.col.origin)} IS NOT NULL AND ${qi(sch.col.origin)} <> '' LIMIT 40`,
      );
      for (const r of rows || []) {
        const c = canonicalOrigin(asStr(r.v));
        if (c && !origins.includes(c)) origins.push(c);
      }
    } catch { /* origin facet is best-effort */ }
  }
  const out: CatalogueFacets = {
    categories, types, brands, partBrands: brands, makes, vehicleBrands: makes, models, years, fuels, origins,
  };
  facetsCache = out;
  try {
    const st1 = getCatalogueStatus();
    const fp1 = await catalogueFingerprint(db, sch).catch(() => '');
    if (fp1 || st1.marker) {
      await setSetting(FACETS_PERSIST_KEY, JSON.stringify({ marker: st1.marker, count: st1.count, fp: fp1, facets: out })).catch(() => undefined);
    }
  } catch { /* in-memory cache still serves this session */ }
  return out;
}

export async function getCatalogueModelsForMake(make: string): Promise<string[]> {
  const opened = await openCatalogueDb();
  if (!opened || !make) return [];
  const { db, schema: sch } = opened;
  if (!sch.vehicles.model || !sch.vehicles.make) return [];
  try {
    const rows = await db.getAllAsync<{ v: string }>(
      `SELECT DISTINCT ${qi(sch.vehicles.model)} AS v FROM vehicles WHERE ${qi(sch.vehicles.make)} = ? COLLATE NOCASE ORDER BY 1 LIMIT 200`,
      [make],
    );
    return (rows || []).map((r) => String(r.v || '')).filter(Boolean);
  } catch { return []; }
}

// ── Detail + similar ──────────────────────────────────────────────────────────
export interface CatalogueSimilar { part: CataloguePart; why: string }
export interface CatalogueDetail { part: CataloguePart; similar: CatalogueSimilar[] }

/** v1.2.5: bounded detail limits — opening a part must never read the table. */
export const DETAIL_COMPAT_LIMIT = 20;
export const DETAIL_RELATED_LIMIT = 12;
export const DETAIL_OPEN_ROW_BUDGET = 1 + DETAIL_COMPAT_LIMIT + DETAIL_RELATED_LIMIT;

/**
 * ONE catalogue row + its fitment rows, bounded (v1.2.5).
 *
 * Opening a part used to run: the row, up to 500 compat rows, up to 40 same-
 * category rows AND up to 12 same-OEM rows — all before the first frame. That
 * is ~550 mapped objects (plus their fitment arrays) per tap and was a real
 * contributor to the force-close. Now:
 *   * the part row is a single-row query (LIMIT 1),
 *   * compat is capped at DETAIL_COMPAT_LIMIT (20) rows,
 *   * related/similar parts are a SEPARATE call the screen makes after the
 *     detail has painted (getCataloguePartRelated).
 * `similar` stays in the shape (always an array) so no caller can crash on
 * `undefined.length`.
 */
export async function getCataloguePartDetail(id: string): Promise<CatalogueDetail | null> {
  const partId = (id || '').trim();
  if (!partId) return null;
  const opened = await openCatalogueDb();
  if (!opened) return null;
  const { db, schema: sch } = opened;
  try {
    const idExpr = sch.col.id ? qi(sch.col.id) : 'rowid';
    const rows = await db.getAllAsync<RawPartRow>(
      `SELECT ${partSelectList(sch)} FROM parts WHERE ${idExpr} = ? LIMIT 1`, [partId],
    );
    if (!rows || !rows.length) return null;
    const part = mapPartRow(rows[0]);

    // v1.2.8: total fitment count for THIS part (one indexed COUNT), shown as
    // "12 of 340 fitments" so a capped list never pretends to be complete.
    let compatTotal = 0;
    if (sch.compat.exists && sch.compat.part) {
      try {
        const crow = await db.getFirstAsync<{ n?: number }>(
          `SELECT COUNT(*) AS n FROM compat WHERE ${qi(sch.compat.part)} = ? LIMIT 1`, [partId],
        );
        compatTotal = Math.max(0, Number(crow?.n || 0));
      } catch { compatTotal = 0; }
    }
    detailCompatTotal = compatTotal;
    // Fitment rows (bounded): a part with 500 compat rows renders 20 and says so.
    if (sch.compat.exists && sch.compat.part && sch.compat.vehicle && sch.vehicles.exists) {
      const vid = sch.vehicles.id || 'rowid';
      const expr = (c: string | null) => (c ? `v.${qi(c)}` : "''");
      const cexpr = (c: string | null) => (c ? `c.${qi(c)}` : "''");
      try {
        const crows = await db.getAllAsync<RawPartRow>(
          `SELECT ${expr(sch.vehicles.make)} AS make, ${expr(sch.vehicles.model)} AS model, ${expr(sch.vehicles.year)} AS year, ${expr(sch.vehicles.yearFrom)} AS year_from, ${expr(sch.vehicles.yearTo)} AS year_to, ${cexpr(sch.compat.year)} AS cyear, ${cexpr(sch.compat.yearFrom)} AS cyear_from, ${cexpr(sch.compat.yearTo)} AS cyear_to, ${expr(sch.vehicles.engine)} AS engine, ${expr(sch.vehicles.fuel)} AS fuel
           FROM compat c JOIN vehicles v ON v.${qi(vid)} = c.${qi(sch.compat.vehicle)}
           WHERE c.${qi(sch.compat.part)} = ? ORDER BY 1, 2 LIMIT ${DETAIL_COMPAT_LIMIT}`,
          [partId],
        );
        // Dedupe identical fitments (the six merged feeds repeat them) while
        // keeping the richest engine/fuel value for each make·model·years.
        const seenFit = new Set<string>();
        const deduped: CompatRow[] = [];
        for (const r of crows || []) {
          const row: CompatRow = {
            make: asStr(r.make), model: asStr(r.model),
            year: asStr(r.year) || asStr(r.cyear),
            engine: asStr(r.engine), fuel: asStr(r.fuel),
            yearFrom: asStr(r.year_from) || asStr(r.cyear_from) || undefined,
            yearTo: asStr(r.year_to) || asStr(r.cyear_to) || undefined,
          };
          const key = `${row.make}|${row.model}|${compatYearLabel(row)}`;
          const k = key.toLowerCase().replace(/[^a-z0-9|]+/g, '');
          if (seenFit.has(k)) continue;
          seenFit.add(k);
          deduped.push(row);
        }
        part.compat = deduped;
        for (const c of part.compat) {
          if (c.model && !part.fitModels.includes(c.model)) part.fitModels.push(c.model);
          if (c.make && !part.fitMakes.includes(c.make)) part.fitMakes.push(c.make);
        }
      } catch { /* compat list is best-effort */ }
    }

    return { part, similar: [] };
  } catch {
    return null;
  }
}

/**
 * Similar / alternate parts — the SECOND, deferred call on the detail screen
 * (after the detail paints). Bounded: ≤20 same-category rows + ≤8 same-OEM
 * rows, merged and sliced to DETAIL_RELATED_LIMIT (12).
 */
/** Fitment row total for the part opened last (honest "n of N"). */
let detailCompatTotal = 0;
export function getLastDetailCompatTotal(): number { return detailCompatTotal; }

/**
 * Detail compatibility MERGED across every merged source and grouped
 * make → model → years, deduped, sorted, capped — two bounded queries for a
 * part that may have thousands of compat rows:
 *   1. `COUNT(*)` for the honest total,
 *   2. one grouped `GROUP BY make, model` read (composite index) capped by SQL.
 * Nothing here loads 85,959 compat rows into JS.
 */
export async function getCatalogueCompatibilityGrouped(
  id: string,
  opts: { maxGroups?: number; maxModels?: number } = {},
): Promise<GroupedCompat & { total: number }> {
  const empty: GroupedCompat & { total: number } = { groups: [], shown: 0, hiddenGroups: 0, hiddenModels: 0, total: 0 };
  const partId = (id || '').trim();
  if (!partId) return empty;
  const opened = await openCatalogueDb();
  if (!opened) return empty;
  const { db } = opened;
  const sch = opened.schema;
  if (!sch.compat.exists || !sch.compat.part || !sch.compat.vehicle || !sch.vehicles.exists) return empty;
  try {
    const cp = qi(sch.compat.part);
    const vid = sch.vehicles.id || 'rowid';
    const mk = sch.vehicles.make ? `v.${qi(sch.vehicles.make)}` : "''";
    const md = sch.vehicles.model ? `v.${qi(sch.vehicles.model)}` : "''";
    const yf = sch.vehicles.yearFrom ? `v.${qi(sch.vehicles.yearFrom)}` : (sch.compat.yearFrom ? `c.${qi(sch.compat.yearFrom)}` : "''");
    const yt = sch.vehicles.yearTo ? `v.${qi(sch.vehicles.yearTo)}` : (sch.compat.yearTo ? `c.${qi(sch.compat.yearTo)}` : "''");
    const yr = sch.vehicles.year ? `v.${qi(sch.vehicles.year)}` : "''";
    const totalRow = await db.getFirstAsync<{ n?: number }>(`SELECT COUNT(*) AS n FROM compat WHERE ${cp} = ? LIMIT 1`, [partId]);
    const total = Math.max(0, Number(totalRow?.n || 0));
    if (!total) return { ...empty, total: 0 };
    const rows = await db.getAllAsync<{ make: string | null; model: string | null; year: string | null; yf: string | null; yt: string | null; n: number }>(
      `SELECT ${mk} AS make, ${md} AS model, ${yr} AS year, ${yf} AS yf, ${yt} AS yt, COUNT(*) AS n `
      + `FROM compat c JOIN vehicles v ON v.${qi(vid)} = c.${qi(sch.compat.vehicle)} `
      + `WHERE c.${cp} = ? GROUP BY ${mk}, ${md}, ${yr}, ${yf}, ${yt} `
      + `ORDER BY make COLLATE NOCASE, model COLLATE NOCASE LIMIT 200`,
      [partId],
    );
    const compatRows: CompatRow[] = (rows || []).map((r) => ({
      make: asStr(r.make), model: asStr(r.model), year: asStr(r.year),
      engine: '', fuel: '',
      yearFrom: asStr(r.yf) || undefined, yearTo: asStr(r.yt) || undefined,
    }));
    const grouped = groupCompatibility(compatRows, {
      maxGroups: opts.maxGroups ?? 8, maxModels: opts.maxModels ?? 6, canonMake: canonicalMake,
    });
    return { ...grouped, total };
  } catch {
    return empty;
  }
}

export async function getCataloguePartRelated(id: string, limit: number = DETAIL_RELATED_LIMIT): Promise<CatalogueSimilar[]> {
  const partId = (id || '').trim();
  const cap = Math.max(1, Math.min(DETAIL_RELATED_LIMIT, Math.floor(Number(limit) || DETAIL_RELATED_LIMIT)));
  if (!partId) return [];
  const opened = await openCatalogueDb();
  if (!opened) return [];
  const { db, schema: sch } = opened;
  const idExpr = sch.col.id ? qi(sch.col.id) : 'rowid';
  try {
    const rows = await db.getAllAsync<RawPartRow>(
      `SELECT ${partSelectList(sch)} FROM parts WHERE ${idExpr} = ? LIMIT 1`, [partId],
    );
    if (!rows || !rows.length) return [];
    const part = mapPartRow(rows[0]);
    const similar: CatalogueSimilar[] = [];
    const seen = new Set<string>([part.id]);
    // v1.2.7 STRICTNESS: a candidate must pass `relatedVerdict` — same OEM /
    // part number, or the same standard part type (with an honest label) — and
    // junk-named rows ('.Box Assy', '.Cap ₹8', mascots) are dropped here too, so
    // no screen can ever render them as related.
    const pushSimilar = (list: CataloguePart[], why: string) => {
      for (const p of list) {
        if (similar.length >= cap) return;
        if (seen.has(p.id)) continue;
        seen.add(p.id);
        const verdict = relatedVerdict(part, p);
        if (!verdict.ok) continue;
        const w = p.brand && part.brand && normalizePartCode(p.brand) !== normalizePartCode(part.brand)
          ? `${verdict.label || why} · alternate brand`
          : (verdict.label || why);
        similar.push({ part: p, why: w });
      }
    };
    if (part.category && sch.col.category) {
      try {
        const srows = await db.getAllAsync<RawPartRow>(
          `SELECT ${partSelectList(sch)} FROM parts WHERE ${qi(sch.col.category)} = ? COLLATE NOCASE AND ${idExpr} <> ? LIMIT 20`,
          [part.category, partId],
        );
        const sims = (srows || []).map(mapPartRow);
        sims.sort((a, b) => {
          const ad = a.brand && part.brand && normalizePartCode(a.brand) === normalizePartCode(part.brand) ? 1 : 0;
          const bd = b.brand && part.brand && normalizePartCode(b.brand) === normalizePartCode(part.brand) ? 1 : 0;
          return ad - bd || a.name.localeCompare(b.name);
        });
        pushSimilar(sims, 'Same category');
      } catch { /* best-effort */ }
    }
    const oemNorm = normalizePartCode(part.oem);
    if (oemNorm.length >= 5 && sch.col.oem) {
      try {
        const prefix = oemNorm.slice(0, 5);
        const srows = await db.getAllAsync<RawPartRow>(
          `SELECT ${partSelectList(sch)} FROM parts WHERE substr(${normExpr(sch.col.oem)}, 1, 5) = ? AND ${idExpr} <> ? LIMIT 8`,
          [prefix, partId],
        );
        pushSimilar((srows || []).map(mapPartRow), 'Same OEM family');
      } catch { /* best-effort */ }
    }
    return similar.slice(0, cap);
  } catch {
    return [];
  }
}

// ══════════════════════════════════════════════════════════════════════════
// v1.2.6 RICH DETAIL — replacements, paged compatibility, fit check, vehicle
// picker options and catalogue capabilities.
//
// Every query below is LIMITed and is called AFTER the detail has painted
// (the screen defers them), so opening a part still reads ≤ 33 rows.
// Strict matching is enforced by the pure helpers in ./catalogueDetail, not
// here — this layer only supplies bounded candidates.
// ══════════════════════════════════════════════════════════════════════════

/** Strongest-evidence replacement rows shown per part. */
export const DETAIL_REPLACEMENT_LIMIT = 10;
/** Candidate parts read per replacement path (2 paths → ≤ 60 rows total). */
export const REPLACEMENT_CANDIDATE_CAP = 30;

export interface CatalogueReplacement {
  part: CataloguePart;
  /** Plain-English reason this is a genuine alternative. */
  reason: string;
  kind: 'same_oem' | 'same_type_shared_fitment';
}

const compatSelect = (sch: SchemaMap) => {
  const vid = sch.vehicles.id || 'rowid';
  const expr = (c: string | null) => (c ? `v.${qi(c)}` : "''");
  const cexpr = (c: string | null) => (c ? `c.${qi(c)}` : "''");
  return {
    vid,
    sql: `SELECT ${expr(sch.vehicles.make)} AS make, ${expr(sch.vehicles.model)} AS model, ${expr(sch.vehicles.year)} AS year, ${expr(sch.vehicles.yearFrom)} AS year_from, ${expr(sch.vehicles.yearTo)} AS year_to, ${cexpr(sch.compat.year)} AS cyear, ${cexpr(sch.compat.yearFrom)} AS cyear_from, ${cexpr(sch.compat.yearTo)} AS cyear_to, ${expr(sch.vehicles.engine)} AS engine, ${expr(sch.vehicles.fuel)} AS fuel, ${cexpr(sch.compat.confidence)} AS confidence, ${cexpr(sch.compat.fuel)} AS cfuel
       FROM compat c JOIN vehicles v ON v.${qi(vid)} = c.${qi(sch.compat.vehicle as string)}`,
  };
};

function mapCompatRow(r: RawPartRow): CompatRow {
  const conf = Number(r.confidence);
  return {
    make: asStr(r.make), model: asStr(r.model),
    year: asStr(r.year) || asStr(r.cyear),
    engine: asStr(r.engine),
    fuel: asStr(r.fuel) || asStr(r.cfuel),
    yearFrom: asStr(r.year_from) || asStr(r.cyear_from) || undefined,
    yearTo: asStr(r.year_to) || asStr(r.cyear_to) || undefined,
    confidence: Number.isFinite(conf) && conf > 0 ? conf : undefined,
  };
}

/** Which optional columns/tables this catalogue file actually has. */
export async function getCatalogueCapabilities(): Promise<Capabilities> {
  const opened = await openCatalogueDb();
  if (!opened) return { hasOffers: false, hasPriceHistory: false, hasMultiImages: false, optionalColumns: [] };
  const { schema: sch } = opened;
  const optionalColumns: string[] = [];
  const map: [keyof SchemaMap['col'], string][] = [
    ['origin', 'origin'], ['partNumberType', 'part_number_type'], ['replacementInterval', 'replacement_interval_hint'],
    ['otherPrice', 'other_source_price_inr'], ['otherSourceUrl', 'other_source_url'],
    ['manufacturerVerified', 'manufacturer_verified'], ['crosscheckSource', 'crosscheck_source'],
    ['crosscheckStatus', 'crosscheck_status'], ['verificationStatus', 'verification_status'],
    ['notes', 'notes'], ['compatibleModelCount', 'compatible_model_count'],
    ['sourceCategoryRaw', 'source_category_raw'], ['fuelApplicability', 'fuel_applicability'],
    ['yearApplicabilityRaw', 'year_applicability_raw'], ['position', 'position'],
    ['country', 'country_of_origin'], ['weight', 'weight'], ['dimensions', 'dimensions'],
    ['manufacturerName', 'manufacturer_name'], ['manufacturerAddress', 'manufacturer_address'],
    ['warranty', 'warranty'],
  ];
  for (const [key, label] of map) if (sch.col[key]) optionalColumns.push(label);
  return {
    hasOffers: sch.extras.offers,
    hasPriceHistory: sch.extras.priceHistory,
    hasMultiImages: !!sch.col.imagesJson,
    optionalColumns,
  };
}

/**
 * REPLACEMENTS / ALTERNATE BRANDS — strict, bounded, each with a reason.
 *
 * Two bounded candidate paths, both LIMITed:
 *   1. same OEM number (normalised: case/dash/space-insensitive)  → ≤30 rows
 *   2. parts sharing a real fitment row with this part             → ≤30 rows
 * Candidates are then filtered by the strict matcher in ./catalogueDetail,
 * which additionally requires the same part type for path 2. Same-category
 * rows with no shared code and no shared fitment are REJECTED: they are
 * "related parts", not replacements.
 */
export async function getCatalogueReplacements(id: string, cap: number = DETAIL_REPLACEMENT_LIMIT): Promise<CatalogueReplacement[]> {
  const partId = (id || '').trim();
  const limit = Math.max(1, Math.min(DETAIL_REPLACEMENT_LIMIT, Math.floor(Number(cap) || DETAIL_REPLACEMENT_LIMIT)));
  if (!partId) return [];
  const opened = await openCatalogueDb();
  if (!opened) return [];
  const { db, schema: sch } = opened;
  const idExpr = sch.col.id ? qi(sch.col.id) : 'rowid';
  try {
    const base = await db.getAllAsync<RawPartRow>(
      `SELECT ${partSelectList(sch)} FROM parts WHERE ${idExpr} = ? LIMIT 1`, [partId],
    );
    if (!base || !base.length) return [];
    const part = mapPartRow(base[0]);
    const candidates: CataloguePart[] = [];
    const seen = new Set<string>([part.id]);

    // Path 1 — exact same OEM number.
    const oemNorm = normalizeCode(part.oem);
    if (oemNorm.length >= 4 && sch.col.oem) {
      try {
        const rows = await db.getAllAsync<RawPartRow>(
          `SELECT ${partSelectList(sch)} FROM parts WHERE ${normExpr(sch.col.oem as string)} = ? AND ${idExpr} <> ? LIMIT ${REPLACEMENT_CANDIDATE_CAP}`,
          [oemNorm, partId],
        );
        for (const r of rows || []) {
          const p = mapPartRow(r);
          if (seen.has(p.id)) continue;
          seen.add(p.id);
          candidates.push(p);
        }
      } catch { /* best effort */ }
    }

    // Path 2 — parts sharing at least one real fitment row (bounded: ≤60 rows,
    // then ≤30 parts). The shared make/model is read in the SAME bounded query
    // so the strict matcher can verify “same type + shared fitment” without a
    // per-candidate lookup.
    const sharedModels = new Map<string, string[]>();
    if (sch.compat.exists && sch.compat.part && sch.compat.vehicle && sch.vehicles.exists) {
      try {
        const vMake = sch.vehicles.make ? `v.${qi(sch.vehicles.make)}` : "''";
        const vModel = sch.vehicles.model ? `v.${qi(sch.vehicles.model)}` : "''";
        const shared = await db.getAllAsync<{ pid: string; make: string; model: string }>(
          `SELECT c2.${qi(sch.compat.part as string)} AS pid, ${vMake} AS make, ${vModel} AS model
             FROM compat c1
             JOIN compat c2 ON c2.${qi(sch.compat.vehicle as string)} = c1.${qi(sch.compat.vehicle as string)}
             JOIN vehicles v ON v.${qi(sch.vehicles.id || 'rowid')} = c1.${qi(sch.compat.vehicle as string)}
            WHERE c1.${qi(sch.compat.part as string)} = ? AND c2.${qi(sch.compat.part as string)} <> ?
            LIMIT ${REPLACEMENT_CANDIDATE_CAP * 2}`,
          [partId, partId],
        );
        for (const r of shared || []) {
          const pid = asStr(r.pid);
          if (!pid || seen.has(pid)) continue;
          const models = sharedModels.get(pid) || [];
          const m = asStr(r.model);
          if (m && !models.includes(m)) models.push(m);
          sharedModels.set(pid, models);
        }
        const ids = [...sharedModels.keys()].slice(0, REPLACEMENT_CANDIDATE_CAP);
        if (ids.length) {
          const placeholders = ids.map(() => '?').join(',');
          const rows = await db.getAllAsync<RawPartRow>(
            `SELECT ${partSelectList(sch)} FROM parts WHERE ${idExpr} IN (${placeholders}) LIMIT ${REPLACEMENT_CANDIDATE_CAP}`,
            ids,
          );
          for (const r of rows || []) {
            const p = mapPartRow(r);
            if (seen.has(p.id)) continue;
            seen.add(p.id);
            // The fitment that proved the link — used by the strict matcher.
            p.fitModels = sharedModels.get(p.id) || [];
            candidates.push(p);
          }
        }
      } catch { /* best effort */ }
    }

    // Fitment models matter for path 2's shared-model rule.
    if (sch.compat.exists && sch.compat.part && sch.compat.vehicle && sch.vehicles.exists) {
      try {
        const cs = compatSelect(sch);
        const rows = await db.getAllAsync<RawPartRow>(
          `${cs.sql} WHERE c.${qi(sch.compat.part)} = ? LIMIT ${DETAIL_COMPAT_LIMIT}`, [partId],
        );
        part.compat = (rows || []).map(mapCompatRow);
        for (const c of part.compat) {
          if (c.model && !part.fitModels.includes(c.model)) part.fitModels.push(c.model);
          if (c.make && !part.fitMakes.includes(c.make)) part.fitMakes.push(c.make);
        }
      } catch { /* best effort */ }
    }

    const out: CatalogueReplacement[] = [];
    for (const cand of candidates) {
      if (out.length >= limit) break;
      // v1.2.7: `alternateVerdict` is the strict rule set — same OEM/part number
      // across brands, or the same standard part type AND a shared vehicle
      // (from compat rows OR the fitment text). Junk names are rejected before
      // any of that is even considered.
      // The shared-fitment proof comes from the bounded compat join above; feed
      // it to the matcher as compatibility rows so “same type + same car” can be
      // verified without a per-candidate query.
      const candForVerdict: Partial<CataloguePart> = (!cand.compat || !cand.compat.length) && cand.fitModels.length
        ? { ...cand, compat: cand.fitModels.map((m) => ({ make: part.fitMakes[0] || '', model: m } as CompatRow)) }
        : cand;
      const v = alternateVerdict(part, candForVerdict);
      if (!v.ok) continue;
      out.push({
        part: { ...cand, fitModels: cand.fitModels.length ? cand.fitModels : part.fitModels, fitMakes: cand.fitMakes.length ? cand.fitMakes : part.fitMakes },
        reason: v.label,
        kind: v.reason === 'same_code' ? 'same_oem' : 'same_type_shared_fitment',
      });
    }
    return out;
  } catch {
    return [];
  }
}

// ── v1.3.0: automatic compatibility sources (owner fix) ──────────────────────
// The part detail screen never asks the shop to choose a Make. Two extra,
// strictly bounded sources feed the "Suitable for" card:
//   1. cross-reference — other parts sharing this part's OEM/part number that
//      DO have compatibility rows (index-backed normalised equality, LIMITed);
//   2. similar parts WITH known fitment — shown only when nothing at all is
//      recorded for this part, labelled "similar, not the same part".
export interface CrossRefFitment {
  /** Compatibility rows inherited from same-code parts (never marked confirmed). */
  rows: CompatRow[];
  /** The code(s) that matched, e.g. ["5581063J00"] — shown as the reason. */
  codes: string[];
  /** Up to 3 source parts, for an honest "via <brand> <part>" label. */
  parts: Array<{ id: string; name: string; brand: string }>;
}

export const CROSS_REF_PART_CAP = 8;
export const CROSS_REF_ROW_CAP = 60;

/**
 * Fitment inherited from parts that share this part's OEM or part number.
 * Two indexed lookups (norm_oem / norm_partno) + one bounded compat read.
 */
export async function getCatalogueCrossRefFitment(
  id: string,
  opts: { partCap?: number; rowCap?: number } = {},
): Promise<CrossRefFitment> {
  const empty: CrossRefFitment = { rows: [], codes: [], parts: [] };
  const partId = (id || '').trim();
  if (!partId) return empty;
  const partCap = Math.max(1, Math.min(CROSS_REF_PART_CAP, Math.floor(opts.partCap ?? CROSS_REF_PART_CAP)));
  const rowCap = Math.max(1, Math.min(CROSS_REF_ROW_CAP, Math.floor(opts.rowCap ?? CROSS_REF_ROW_CAP)));
  const opened = await openCatalogueDb();
  if (!opened) return empty;
  const { db, schema: sch } = opened;
  if (!sch.compat.exists || !sch.compat.part || !sch.compat.vehicle || !sch.vehicles.exists) return empty;
  const idExpr = sch.col.id ? qi(sch.col.id) : 'rowid';
  try {
    const base = await db.getAllAsync<RawPartRow>(
      `SELECT ${partSelectList(sch)} FROM parts WHERE ${idExpr} = ? LIMIT 1`, [partId],
    );
    if (!base || !base.length) return empty;
    const part = mapPartRow(base[0]);

    // Which codes can be used for a cross-reference (≥4 chars after normalising).
    const wanted: Array<{ col: string | null; code: string }> = [];
    const oemNorm = normalizeCode(part.oem);
    if (oemNorm.length >= 4 && sch.col.oem) wanted.push({ col: sch.col.oem, code: oemNorm });
    const pnNorm = normalizeCode(part.partNumber);
    if (pnNorm.length >= 4 && pnNorm !== oemNorm && sch.col.partNumber) wanted.push({ col: sch.col.partNumber, code: pnNorm });
    if (!wanted.length) return empty;

    const otherIds: string[] = [];
    const parts: Array<{ id: string; name: string; brand: string }> = [];
    const codes: string[] = [];
    for (const w of wanted) {
      try {
        const rows = await db.getAllAsync<{ id: string; name: string | null; brand: string | null }>(
          `SELECT ${sch.col.id ? qi(sch.col.id) : 'rowid'} AS id, ${sch.col.name ? qi(sch.col.name) : "''"} AS name, ${sch.col.brand ? qi(sch.col.brand) : "''"} AS brand `
          + `FROM parts WHERE ${normExpr(w.col as string)} = ? AND ${idExpr} <> ? LIMIT ${partCap}`,
          [w.code, partId],
        );
        for (const r of rows || []) {
          const pid = asStr(r.id);
          if (!pid || otherIds.includes(pid)) continue;
          otherIds.push(pid);
          parts.push({ id: pid, name: asStr(r.name), brand: asStr(r.brand) });
        }
        if (rows && rows.length) codes.push(w.code);
      } catch { /* best effort — a missing index only costs time, never correctness */ }
    }
    if (!otherIds.length) return { rows: [], codes: [], parts: [] };

    // One bounded compat read for every same-code part.
    const ids = otherIds.slice(0, partCap);
    const placeholders = ids.map(() => '?').join(',');
    const cs = compatSelect(sch);
    const rows = await db.getAllAsync<RawPartRow>(
      `${cs.sql} WHERE c.${qi(sch.compat.part)} IN (${placeholders}) LIMIT ${rowCap}`, ids,
    );
    const seen = new Set<string>();
    const out: CompatRow[] = [];
    for (const r of rows || []) {
      const row = mapCompatRow(r);
      if (!row.make && !row.model) continue;
      const key = `${row.make}|${row.model}|${compatYearLabel(row)}`.toLowerCase().replace(/[^a-z0-9|]+/g, '');
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(row);
    }
    return { rows: out, codes, parts: parts.slice(0, 3) };
  } catch {
    return empty;
  }
}

export interface SimilarWithFitment {
  part: CataloguePart;
  /** Grouped fitment for that part (bounded). */
  groups: CompatGroup[];
  fitmentRows: number;
}

/**
 * Similar parts that DO have known fitment — used only when this part has none.
 * "Similar" = same category (or same brand when the category is unusable),
 * excluding this part; each result carries its own cars so the shop sees why it
 * is being suggested. Clearly labelled in the UI as similar, not the same part.
 */
export async function getCatalogueSimilarWithFitment(
  id: string,
  limit = 4,
): Promise<SimilarWithFitment[]> {
  const cap = Math.max(1, Math.min(6, Math.floor(Number(limit) || 4)));
  const partId = (id || '').trim();
  if (!partId) return [];
  const opened = await openCatalogueDb();
  if (!opened) return [];
  const { db, schema: sch } = opened;
  if (!sch.compat.exists || !sch.compat.part || !sch.compat.vehicle || !sch.vehicles.exists) return [];
  if (!sch.col.category) return [];
  const idExpr = sch.col.id ? qi(sch.col.id) : 'rowid';
  try {
    const base = await db.getAllAsync<RawPartRow>(
      `SELECT ${partSelectList(sch)} FROM parts WHERE ${idExpr} = ? LIMIT 1`, [partId],
    );
    if (!base || !base.length) return [];
    const part = mapPartRow(base[0]);
    const category = asStr(part.category);
    if (!category) return [];

    // Candidates: same category, has at least one compat row. Bounded by the
    // category index + LIMIT — never a scan of the compat table.
    const candRows = await db.getAllAsync<RawPartRow>(
      `SELECT ${partSelectList(sch)} FROM parts `
      + `WHERE parts.${qi(sch.col.category)} = ? AND ${idExpr} <> ? `
      + `AND EXISTS (SELECT 1 FROM compat c WHERE c.${qi(sch.compat.part)} = ${idExpr}) `
      + `ORDER BY ${idExpr} LIMIT ${cap * 3}`,
      [category, partId],
    );
    const cands = (candRows || []).map(mapPartRow).filter((p) => p && p.id && p.id !== partId);
    if (!cands.length) return [];

    // One bounded read per candidate (≤6 candidates × ≤12 rows) with the part
    // id selected alongside, so grouping happens in JS without a second query.
    const cs = compatSelect(sch);
    const fitByPart = new Map<string, CompatRow[]>();
    for (const cand of cands.slice(0, cap * 2)) {
      try {
        const rows = await db.getAllAsync<RawPartRow>(
          `${cs.sql} WHERE c.${qi(sch.compat.part)} = ? ORDER BY 1, 2 LIMIT 12`, [cand.id],
        );
        const mapped = (rows || []).map(mapCompatRow).filter((r) => r.make || r.model);
        if (mapped.length) fitByPart.set(cand.id, mapped);
      } catch { /* skip this candidate */ }
    }

    const out: SimilarWithFitment[] = [];
    for (const cand of cands) {
      if (out.length >= cap) break;
      const list = fitByPart.get(cand.id) || [];
      if (!list.length) continue;
      const grouped = groupCompatibility(list, { maxGroups: 3, maxModels: 3, canonMake: canonicalMake });
      if (!grouped.groups.length) continue;
      out.push({ part: cand, groups: grouped.groups, fitmentRows: list.length });
    }
    return out;
  } catch {
    return [];
  }
}


export interface CompatPage {
  rows: CompatRow[];
  offset: number;
  limit: number;
  /** Total compatibility rows for this part (COUNT only — never the rows). */
  total: number;
  hasMore: boolean;
}

/**
 * Paged full compatibility list. One page = ≤40 rows (default 20) plus a
 * COUNT. "View more" asks for the next page; nothing ever loads thousands of
 * rows on open.
 */
export async function getCatalogueCompatibilityPage(id: string, offset = 0, limit: number = COMPAT_PAGE_SIZE): Promise<CompatPage> {
  const partId = (id || '').trim();
  const b = compatPageBounds(offset, limit);
  const empty: CompatPage = { rows: [], offset: b.offset, limit: b.limit, total: 0, hasMore: false };
  if (!partId) return empty;
  const opened = await openCatalogueDb();
  if (!opened) return empty;
  const { db, schema: sch } = opened;
  if (!sch.compat.exists || !sch.compat.part || !sch.compat.vehicle || !sch.vehicles.exists) return empty;
  try {
    const cs = compatSelect(sch);
    const partCol = qi(sch.compat.part);
    const rows = await db.getAllAsync<RawPartRow>(
      `${cs.sql} WHERE c.${partCol} = ? ORDER BY make COLLATE NOCASE, model COLLATE NOCASE, year LIMIT ${b.limit} OFFSET ${b.offset}`,
      [partId],
    );
    let total = 0;
    try {
      const c = await db.getFirstAsync<{ n: number }>(`SELECT COUNT(*) AS n FROM compat WHERE ${partCol} = ?`, [partId]);
      total = Number(c?.n || 0);
    } catch { total = b.offset + (rows || []).length; }
    return {
      rows: (rows || []).map(mapCompatRow),
      offset: b.offset,
      limit: b.limit,
      total,
      hasMore: b.offset + (rows || []).length < total,
    };
  } catch {
    return empty;
  }
}

/**
 * "Check compatibility" — does this part fit the chosen vehicle?
 * Reads ≤6 compatibility rows for that make/model (bounded) and answers
 * fits / does-not-fit / not-enough-data from real rows only.
 */
export async function checkCatalogueFit(
  id: string,
  vehicle: { make?: string; model?: string; year?: number | string },
): Promise<FitCheck> {
  const partId = (id || '').trim();
  const none: FitCheck = { verdict: 'unknown', text: 'Not enough data to say', reason: 'Catalogue not available on this phone.', matched: [] };
  if (!partId) return { ...none, reason: 'No part selected.' };
  const opened = await openCatalogueDb();
  if (!opened) return none;
  const { db, schema: sch } = opened;
  if (!sch.compat.exists || !sch.compat.part || !sch.compat.vehicle || !sch.vehicles.exists) {
    return { ...none, reason: 'This catalogue has no compatibility table, so fitment cannot be confirmed.' };
  }
  const make = String(vehicle && vehicle.make ? vehicle.make : '').trim();
  const model = String(vehicle && vehicle.model ? vehicle.model : '').trim();
  try {
    const cs = compatSelect(sch);
    const where = [
      `c.${qi(sch.compat.part)} = ?`,
      make && sch.vehicles.make ? `v.${qi(sch.vehicles.make)} = ? COLLATE NOCASE` : '',
      model && sch.vehicles.model ? `v.${qi(sch.vehicles.model)} = ? COLLATE NOCASE` : '',
    ].filter(Boolean).join(' AND ');
    const params: unknown[] = [partId];
    if (make && sch.vehicles.make) params.push(make);
    if (model && sch.vehicles.model) params.push(model);
    const rows = await db.getAllAsync<RawPartRow>(`${cs.sql} WHERE ${where} LIMIT 6`, params);
    const strict = evaluateFit((rows || []).map(mapCompatRow), vehicle);
    if (strict.verdict !== 'unknown') return strict;

    // ── v1.2.7: MERGED EVIDENCE ────────────────────────────────────────────
    // Compat covers ~24.7% of the catalogue. When it has nothing, the fitment
    // TEXT and the part title still say plenty (“Ford EcoSport 2013-2019”), and
    // the old check answered “no vehicle recorded” while the screen showed exactly
    // that text. Read the text columns (one bounded row) and decide on the merged
    // evidence — labelled with how confident we are.
  } catch {
    return { ...none, reason: 'The catalogue could not be read for this vehicle.' };
  }
  // Text fallback lives outside the compat try-block so a missing text column
  // (old catalogue) can never break the compat path above.
  try {
    return await fitFromTextEvidence(db, sch, partId, vehicle, none);
  } catch {
    return { ...none, reason: 'The catalogue could not be read for this vehicle.' };
  }
}

/** Fitment-text / title evidence for the fit check (bounded, one row). */
async function fitFromTextEvidence(
  db: CatalogueDbLike,
  sch: SchemaMap,
  partId: string,
  vehicle: { make?: string; model?: string; year?: number | string },
  none: FitCheck,
): Promise<FitCheck> {
  const cols: string[] = [qi(sch.col.id || 'id')];
  if (sch.col.name) cols.push(qi(sch.col.name));
  if (sch.col.fitmentText) cols.push(qi(sch.col.fitmentText));
  if (sch.col.description) cols.push(qi(sch.col.description));
  if (sch.col.category) cols.push(qi(sch.col.category));
  if (sch.col.fuel) cols.push(qi(sch.col.fuel));
  const row = await db.getFirstAsync<Record<string, unknown>>(
    `SELECT ${cols.join(', ')} FROM ${qi('parts')} WHERE ${qi(sch.col.id || 'id')} = ? LIMIT 1`,
    [partId],
  );
  if (!row) return none;
  const textOf = (c?: string | null) => (c ? String((row as Record<string, unknown>)[c] ?? '') : '');
  const evidence = buildCompatibilityEvidence({
    name: textOf(sch.col.name),
    fitmentText: textOf(sch.col.fitmentText),
    description: textOf(sch.col.description),
    category: textOf(sch.col.category),
    fuel: textOf(sch.col.fuel),
    compat: [],
  }, null);
  const fit = checkFitWithEvidence(evidence, vehicle);
  return {
    verdict: fit.verdict,
    text: fit.text,
    reason: fit.reason,
    matched: fit.matched.map((e) => ({
      make: e.make, model: e.model,
      year: e.yearFrom ?? undefined,
      yearFrom: e.yearFrom ?? undefined,
      yearTo: e.yearTo ?? undefined,
      fuel: e.fuel || undefined,
    })) as unknown as FitCheck['matched'],
    // Confidence travels with the verdict so the UI can label it honestly.
    confidence: fit.confidence ?? undefined,
  } as FitCheck;
}

/** Distinct vehicle makes for the compatibility picker (bounded). */
export async function getCatalogueVehicleMakes(): Promise<string[]> {
  const opened = await openCatalogueDb();
  if (!opened) return [];
  const { db, schema: sch } = opened;
  if (!sch.vehicles.exists || !sch.vehicles.make) return [];
  try {
    const rows = await db.getAllAsync<{ v: string }>(
      `SELECT DISTINCT ${qi(sch.vehicles.make)} AS v FROM vehicles WHERE ${qi(sch.vehicles.make)} IS NOT NULL AND ${qi(sch.vehicles.make)} <> '' ORDER BY 1 LIMIT 200`,
    );
    return (rows || []).map((r) => asStr(r.v)).filter(Boolean);
  } catch { return []; }
}

/** Model options for a make (bounded, from the real vehicles table). */
export async function getCatalogueModelsForVehicleMake(make: string): Promise<string[]> {
  return getCatalogueModelsForMake(make);
}

/** Year options for a make+model, from real year bounds. */
export async function getCatalogueYearsForModel(make: string, model: string): Promise<number[]> {
  const opened = await openCatalogueDb();
  if (!opened) return [];
  const { db, schema: sch } = opened;
  if (!sch.vehicles.exists || !sch.vehicles.make || !sch.vehicles.model) return [];
  try {
    const cols = [sch.vehicles.year, sch.vehicles.yearFrom, sch.vehicles.yearTo]
      .filter((c): c is string => !!c)
      .map((c) => `${qi(c)} AS ${qi(c)}`);
    if (!cols.length) return [];
    const rows = await db.getAllAsync<Record<string, unknown>>(
      `SELECT ${cols.join(', ')} FROM vehicles WHERE ${qi(sch.vehicles.make)} = ? COLLATE NOCASE AND ${qi(sch.vehicles.model)} = ? COLLATE NOCASE LIMIT 40`,
      [make, model],
    );
    const norm2 = (rows || []).map((r) => ({
      year: sch.vehicles.year ? r[sch.vehicles.year] : undefined,
      yearFrom: sch.vehicles.yearFrom ? r[sch.vehicles.yearFrom] : undefined,
      yearTo: sch.vehicles.yearTo ? r[sch.vehicles.yearTo] : undefined,
    }));
    return vehicleYears(norm2);
  } catch { return []; }
}

// ── Tabs-based inventory label helper ─────────────────────────────────────────
/** Normalised code keys for a locally held item (for in-stock labelling). */
export function stockKeysOf(oem: string, partNumber: string, barcode: string): string[] {
  return [oem, partNumber, barcode].map(normalizePartCode).filter(Boolean);
}

// ── Optional ONLINE pgvector enhancement (dormant until embeddings exist) ────
/**
 * Hybrid online ranking hook. No-ops (returns []) unless Supabase is
 * configured AND a user is signed in; never blocks or alters offline search.
 * The matching `match_catalogue` RPC is defined in
 * supabase/catalogue-vector-migration.sql and returns [] until part
 * embeddings are generated server-side — see EMBEDDINGS.md. Imported lazily
 * so offline/test paths never load the Supabase stack.
 */
export async function searchCatalogueOnlineVector(query: string): Promise<CataloguePart[]> {
  try {
    const sb = await import('./supabase');
    const client = await sb.getSupabaseClient();
    if (!client) return [];
    const { data: sessionData } = await client.auth.getSession();
    if (!sessionData?.session) return [];
    const { data, error } = await client.rpc('match_catalogue', { query_text: query, match_count: 10 });
    if (error || !Array.isArray(data)) return [];
    const parts = data.map((r: Record<string, unknown>) => mapPartRow(r));
    // Bug 14: embedding/semantic hits never outrank explicit part-type +
    // model tokens — re-rank (and drop zero-relevance hits) locally.
    if (!query.trim()) return parts;
    return rankCatalogueParts(parseCatalogueQuery(query), parts, {}).map((r) => r.part);
  } catch {
    return [];
  }
}

export type { LookupDraft };
