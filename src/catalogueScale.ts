// ── Catalogue scale layer (200k parts) ───────────────────────────────────────
// Everything in this module exists because the merged catalogue is ~202,918
// parts / ~85,959 compatibility rows / ~43,781 images. It is deliberately
// PURE-ish and DB-agnostic (talks to the CatalogueDbLike the app already uses)
// so the same code runs on the phone, on the placeholder asset and in the
// tests against a deterministic simulated 200k database.
//
// THREE RULES THIS MODULE ENFORCES:
//
//  1. NEVER DESTROY THE OWNER'S CATALOGUE FILE. The owner injects their own
//     catalogue.db into the app's SQLite directory. The upgrade/first-open path
//     must ADOPT that file (validate → adopt → index → fingerprint), never
//     truncate, re-seed or re-extract over it. `classifyExistingCatalogue()`
//     is the single decision point used by doEnsure(); it returns 'adopt' for
//     any readable catalogue with ≥1 part, and the only destructive path is
//     guarded behind an explicit owner request (see catalogue.ts).
//
//  2. INDEX EVERYTHING THE QUERIES TOUCH, IDEMPOTENTLY. `ensureScaleIndexes()`
//     only ever runs `CREATE INDEX IF NOT EXISTS` and `ANALYZE`. It never
//     inserts, updates, deletes, truncates or drops. It is version-guarded
//     (bump SCALE_INDEX_VERSION to re-run) and fingerprint-guarded (a newly
//     injected DB re-runs it automatically). It records the parts/compat row
//     counts before and after so a test can prove nothing changed.
//
//  3. CACHE COUNTS BY CONTENT FINGERPRINT, NOT BY FILE MARKER. Vehicle /
//     category / brand counts are the expensive part of the picker. They are
//     computed once (index-only GROUP BYs), persisted in the settings KV and
//     restored instantly on the next open. The cache key is a fingerprint of
//     the actual contents (parts, compat, images, max id) so an injected or
//     swapped catalogue invalidates it correctly instead of showing stale
//     numbers.
//
// No imports from catalogue.ts (avoids a cycle): the schema map arrives as a
// structural type.

import { getSetting, setSetting } from './db';

/** Bump to force the index migration to re-run on devices. */
export const SCALE_INDEX_VERSION = 'v3';
export const SCALE_INDEX_KEY = 'catalogue_scale_index_v3';
export const SCALE_COUNTS_KEY = 'catalogue_scale_counts_v3';
/** Counts cache payload version — a shape change invalidates old payloads. */
export const SCALE_COUNTS_PAYLOAD = 3;

/** Row-count safety net: a catalogue this small never needs the scale path. */
export const SCALE_MIN_ROWS = 5000;

// ── Minimal structural views of the runtime schema map ───────────────────────
export interface ScaleSchema {
  col: {
    id: string | null; name: string | null; brand: string | null; category: string | null;
    oem: string | null; partNumber: string | null; barcode: string | null;
    type?: string | null; subcategory?: string | null; fitmentText?: string | null;
    yearFrom?: string | null; yearTo?: string | null; fuel?: string | null;
  };
  vehicles: {
    exists: boolean; id?: string | null; make?: string | null; model?: string | null;
    year?: string | null; yearFrom?: string | null; yearTo?: string | null;
    engine?: string | null; fuel?: string | null;
  };
  compat: {
    exists: boolean; part?: string | null; vehicle?: string | null;
    year?: string | null; yearFrom?: string | null; yearTo?: string | null;
    fuel?: string | null;
  };
  images?: { exists: boolean; table: string | null; part: string | null; url: string | null };
}

export interface ScaleDb {
  execAsync(sql: string): Promise<unknown>;
  getAllAsync<T = unknown>(sql: string, params?: unknown[]): Promise<T[]>;
  getFirstAsync<T = unknown>(sql: string, params?: unknown[]): Promise<T | null>;
}

const qi = (col: string) => `"${col.replace(/"/g, '""')}"`;

// ── Normalisation expressions (must match index expressions EXACTLY) ─────────
/**
 * SQL expression that normalises a part code the same way
 * `normalizePartCode()` does in JS for the characters that matter to a
 * human-typed code: upper-cased with spaces, hyphens, dots, slashes and
 * underscores removed. An index on this expression turns "is this code in
 * the catalogue?" from a 202k-row scan into a B-tree probe.
 */
export function normCodeSql(col: string): string {
  const c = qi(col);
  return `REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(UPPER(COALESCE(${c},'')),' ',''),'-',''),'.',''),'/',''),'_','')`;
}

/** Lower-cased, whitespace-collapsed name expression (prefix-searchable). */
export function normNameSql(col: string): string {
  const c = qi(col);
  return `TRIM(LOWER(COALESCE(${c},'')))`;
}

/** Flattened lower-case brand expression (matches `brandKey`'s spirit). */
export function flatBrandSql(col: string): string {
  const c = qi(col);
  return `REPLACE(REPLACE(REPLACE(REPLACE(LOWER(COALESCE(${c},'')),'-',''),' ',''),'_',''),'.','')`;
}

/** JS mirror of `normCodeSql` (used for tests + candidate de-duplication). */
export function normCodeJs(value: string): string {
  return String(value || '').toUpperCase().replace(/[\s\-.\\/_]/g, '');
}

// ── Index plan ───────────────────────────────────────────────────────────────
export interface IndexSpec {
  name: string;
  table: string;
  /** Full CREATE INDEX statement (always IF NOT EXISTS). */
  sql: string;
  /** Why this index exists — shown in the audit report / tests. */
  purpose: string;
}

/**
 * The complete index plan for a merged 200k catalogue. Every entry is:
 *   * guarded by column existence (an older/placeholder DB simply skips it),
 *   * IF NOT EXISTS (safe to re-run forever),
 *   * additive only (never touches a row).
 */
export function scaleIndexSpecs(sch: ScaleSchema): IndexSpec[] {
  const out: IndexSpec[] = [];
  const add = (name: string, table: string, sql: string, purpose: string) => {
    if (!out.some((s) => s.name === name)) out.push({ name, table, sql, purpose });
  };
  const parts: string[] = [];
  // 1. Normalised code lookups: exact part number, OEM and SKU/barcode.
  //    These power the scanner fast-path, the "typed a code" pin and the
  //    tier-1/tier-2 ranking buckets.
  if (sch.col.oem) {
    add('idx_parts_norm_oem_v3', 'parts',
      `CREATE INDEX IF NOT EXISTS idx_parts_norm_oem_v3 ON parts (${normCodeSql(sch.col.oem)})`,
      'exact + prefix OEM lookup');
  }
  if (sch.col.partNumber) {
    add('idx_parts_norm_partno_v3', 'parts',
      `CREATE INDEX IF NOT EXISTS idx_parts_norm_partno_v3 ON parts (${normCodeSql(sch.col.partNumber)})`,
      'exact + prefix part-number (SKU) lookup');
  }
  if (sch.col.barcode) {
    add('idx_parts_norm_barcode_v3', 'parts',
      `CREATE INDEX IF NOT EXISTS idx_parts_norm_barcode_v3 ON parts (${normCodeSql(sch.col.barcode)})`,
      'barcode / EAN lookup');
  }
  // 2. Name token prefix search (index-backed tier-4 token match) and the
  //    alphanumeric name index used by tier 3 ("brakepad" → "Brake Pad Set").
  if (sch.col.name) {
    add('idx_parts_norm_name_v3', 'parts',
      `CREATE INDEX IF NOT EXISTS idx_parts_norm_name_v3 ON parts (${normNameSql(sch.col.name)})`,
      'name token / prefix search without a table scan');
    add('idx_parts_norm_namealpha_v3', 'parts',
      `CREATE INDEX IF NOT EXISTS idx_parts_norm_namealpha_v3 ON parts (${normCodeSql(sch.col.name)})`,
      'normalised alphanumeric name prefix (tier 3)');
  }
  // 3. Brand filter (raw spellings vary per feed: MSGP / MARUTI-SUZUKI / …).
  if (sch.col.brand) {
    add('idx_parts_norm_brand_v3', 'parts',
      `CREATE INDEX IF NOT EXISTS idx_parts_norm_brand_v3 ON parts (${flatBrandSql(sch.col.brand)})`,
      'brand filter across merged feed spellings');
  }
  // 4. Category browse ordered by id: filter + sort in ONE index pass, so a
  //    deep page never builds a temp B-tree over 202k rows.
  const idCol = sch.col.id;
  if (sch.col.category && idCol) {
    add('idx_parts_cat_id_v3', 'parts',
      `CREATE INDEX IF NOT EXISTS idx_parts_cat_id_v3 ON parts (${qi(sch.col.category)}, ${qi(idCol)})`,
      'category browse + stable id ordering (page-safe)');
  }
  // 5. Same for the type/subcategory columns the TYPE chip filters on.
  if (sch.col.type && idCol) {
    add('idx_parts_type_id_v3', 'parts',
      `CREATE INDEX IF NOT EXISTS idx_parts_type_id_v3 ON parts (${qi(sch.col.type)}, ${qi(idCol)})`,
      'type filter + stable ordering');
  }
  // 6. Compatibility BOTH directions, as composites. part→vehicles powers the
  //    detail fitment page; vehicle→parts powers vehicle-first browsing.
  if (sch.compat.exists && sch.compat.part && sch.compat.vehicle) {
    add('idx_compat_part_vehicle_v3', 'compat',
      `CREATE INDEX IF NOT EXISTS idx_compat_part_vehicle_v3 ON compat (${qi(sch.compat.part)}, ${qi(sch.compat.vehicle)})`,
      'part → vehicles (detail fitment, EXISTS probes)');
    add('idx_compat_vehicle_part_v3', 'compat',
      `CREATE INDEX IF NOT EXISTS idx_compat_vehicle_part_v3 ON compat (${qi(sch.compat.vehicle)}, ${qi(sch.compat.part)})`,
      'vehicle → parts (vehicle-first browse, category counts)');
    // Year-bounded fitment reads (detail + year filters) stay on one index.
    if (sch.compat.yearFrom || sch.compat.yearTo) {
      const extra = [sch.compat.yearFrom, sch.compat.yearTo].filter(Boolean) as string[];
      add('idx_compat_part_years_v3', 'compat',
        `CREATE INDEX IF NOT EXISTS idx_compat_part_years_v3 ON compat (${qi(sch.compat.part as string)}, ${extra.map(qi).join(', ')})`,
        'detail fitment with year range, no sort');
    }
  }
  // 7. Vehicle picker / cascade: make → model → years in one index.
  if (sch.vehicles.exists && sch.vehicles.make && sch.vehicles.model) {
    const cols = [sch.vehicles.make, sch.vehicles.model, sch.vehicles.yearFrom, sch.vehicles.yearTo]
      .filter(Boolean) as string[];
    add('idx_veh_make_model_v3', 'vehicles',
      `CREATE INDEX IF NOT EXISTS idx_veh_make_model_v3 ON vehicles (${cols.map(qi).join(', ')})`,
      'vehicle picker cascade (make → model → years)');
  }
  // 8. Images by part (43,781 rows) — batch-fetch for a page of ≤30 rows.
  const img = sch.images;
  if (img && img.exists && img.table && img.part) {
    add('idx_images_part_v3', img.table,
      `CREATE INDEX IF NOT EXISTS idx_images_part_v3 ON ${qi(img.table)} (${qi(img.part)})`,
      'image batch-fetch per page (no N+1)');
  }
  void parts;
  return out;
}

export interface IndexRunResult {
  version: string;
  fingerprint: string;
  created: string[];
  existed: string[];
  failed: { name: string; error: string }[];
  analysed: boolean;
  skippedReason: string;
  ms: number;
  partsBefore: number;
  partsAfter: number;
  compatBefore: number;
  compatAfter: number;
}

/** Tables that exist, so a spec for a missing optional table is skipped loudly. */
async function tableExists(db: ScaleDb, table: string): Promise<boolean> {
  try {
    const row = await db.getFirstAsync<{ n?: number }>(
      `SELECT COUNT(*) AS n FROM sqlite_master WHERE type IN ('table','view') AND name = ?`, [table],
    );
    return Number(row?.n || 0) > 0;
  } catch { return false; }
}

async function countTable(db: ScaleDb, table: string): Promise<number> {
  try {
    const row = await db.getFirstAsync<{ n?: number }>(`SELECT COUNT(*) AS n FROM ${qi(table)}`);
    return Number(row?.n || 0);
  } catch { return 0; }
}

async function indexNames(db: ScaleDb, table: string): Promise<Set<string>> {
  const out = new Set<string>();
  try {
    const rows = await db.getAllAsync<{ name?: string }>(`PRAGMA index_list(${qi(table)})`);
    for (const r of rows || []) if (r && r.name) out.add(String(r.name));
  } catch { /* no indexes readable */ }
  return out;
}

/**
 * Create every index in the plan that is missing. Idempotent, upgrade-safe and
 * NON-DESTRUCTIVE: only `CREATE INDEX IF NOT EXISTS` and `ANALYZE` are issued.
 *
 * @param force  re-run even when the stored version/fingerprint matches (tests)
 */
export async function ensureScaleIndexes(
  db: ScaleDb,
  sch: ScaleSchema,
  opts: { force?: boolean; fingerprint?: string } = {},
): Promise<IndexRunResult> {
  const started = Date.now();
  const fingerprint = opts.fingerprint || await catalogueFingerprint(db, sch);
  const result: IndexRunResult = {
    version: SCALE_INDEX_VERSION, fingerprint, created: [], existed: [], failed: [],
    analysed: false, skippedReason: '', ms: 0,
    partsBefore: await countTable(db, 'parts'), partsAfter: 0,
    compatBefore: sch.compat.exists ? await countTable(db, 'compat') : 0, compatAfter: 0,
  };
  let stored = '';
  if (!opts.force) {
    stored = await getSetting(SCALE_INDEX_KEY, '').catch(() => '');
  }
  if (!opts.force && stored) {
    try {
      const parsed = JSON.parse(stored) as { version?: string; fingerprint?: string };
      if (parsed && parsed.version === SCALE_INDEX_VERSION && parsed.fingerprint === fingerprint) {
        result.skippedReason = 'already indexed for this catalogue fingerprint';
        result.partsAfter = result.partsBefore;
        result.compatAfter = result.compatBefore;
        result.ms = Date.now() - started;
        return result;
      }
    } catch { /* corrupt marker → rebuild below */ }
  }

  const specs = scaleIndexSpecs(sch);
  const tables = new Set<string>();
  for (const spec of specs) {
    if (!tables.has(spec.table) && !(await tableExists(db, spec.table))) {
      result.failed.push({ name: spec.name, error: `table ${spec.table} not present` });
      continue;
    }
    tables.add(spec.table);
    const before = await indexNames(db, spec.table);
    if (before.has(spec.name)) { result.existed.push(spec.name); continue; }
    try {
      await db.execAsync(spec.sql);
      result.created.push(spec.name);
    } catch (e) {
      result.failed.push({ name: spec.name, error: e instanceof Error ? e.message : String(e) });
    }
  }
  // Planner stats: cheap, guarded, and only useful once the indexes exist.
  // (ANALYZE writes sqlite_stat1 — an index statistic table, never part data.)
  if (result.created.length) {
    try {
      await db.execAsync('PRAGMA analysis_limit = 400;');
      await db.execAsync('ANALYZE;');
      result.analysed = true;
    } catch { result.analysed = false; }
  }
  result.partsAfter = await countTable(db, 'parts');
  result.compatAfter = sch.compat.exists ? await countTable(db, 'compat') : 0;
  result.ms = Date.now() - started;
  // Only remember success when nothing failed — a failed index is retried on
  // the next open instead of being permanently marked done.
  if (!result.failed.length) {
    await setSetting(SCALE_INDEX_KEY, JSON.stringify({
      version: SCALE_INDEX_VERSION, fingerprint, at: Date.now(), created: result.created,
    })).catch(() => undefined);
  }
  return result;
}

/** Test hook: forget the "already indexed" marker. */
export async function __resetScaleIndexMarker(): Promise<void> {
  await setSetting(SCALE_INDEX_KEY, '').catch(() => undefined);
}

// ── Fingerprint ──────────────────────────────────────────────────────────────
export interface FingerprintParts {
  parts: number; compat: number; images: number; vehicles: number; maxId: string; schema: string;
}

let fpCache: string | null = null;
let fpPartsCache: FingerprintParts | null = null;

/** Deterministic FNV-1a over a compact string (no crypto dependency). */
export function fnv1aString(input: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i) & 0xff;
    h = Math.imul(h, 0x01000193);
    h ^= (input.charCodeAt(i) >> 8) & 0xff;
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

/**
 * Content fingerprint of the catalogue that is actually open. Cheap (four
 * indexed counts + one MAX), stable across launches, and it changes the moment
 * a different catalogue file is injected — which is exactly what the counts
 * cache and the index guard key on.
 */
export async function catalogueFingerprint(db: ScaleDb, sch: ScaleSchema, force = false): Promise<string> {
  if (!force && fpCache) return fpCache;
  const parts = await countTable(db, 'parts');
  const compat = sch.compat.exists ? await countTable(db, 'compat') : 0;
  const images = sch.images && sch.images.exists && sch.images.table ? await countTable(db, sch.images.table) : 0;
  const vehicles = sch.vehicles.exists ? await countTable(db, 'vehicles') : 0;
  let maxId = '';
  if (sch.col.id) {
    try {
      const row = await db.getFirstAsync<{ v?: unknown }>(`SELECT MAX(${qi(sch.col.id)}) AS v FROM parts LIMIT 1`);
      maxId = row && row.v !== null && row.v !== undefined ? String(row.v) : '';
    } catch { maxId = ''; }
  }
  const schemaKey = [sch.col.id, sch.col.name, sch.col.oem, sch.col.partNumber, sch.col.barcode,
    sch.col.category, sch.col.brand, sch.vehicles.make, sch.vehicles.model, sch.compat.part, sch.compat.vehicle]
    .map((c) => c || '-').join('|');
  fpPartsCache = { parts, compat, images, vehicles, maxId, schema: schemaKey };
  fpCache = `p${parts}-c${compat}-i${images}-v${vehicles}-m${maxId || '0'}-${fnv1aString(schemaKey)}`;
  return fpCache;
}

export function fingerprintParts(): FingerprintParts | null { return fpPartsCache; }
export function __resetScaleCaches(): void {
  fpCache = null; fpPartsCache = null; countsMem = null; countsState = 'idle';
}

// ── Counts (vehicle / category / brand), cached by fingerprint ───────────────
export interface ScaleOption { value: string; count: number }

export interface CatalogueCounts {
  payload: number;
  fingerprint: string;
  parts: number;
  compat: number;
  images: number;
  vehicles: number;
  categories: ScaleOption[];
  brands: ScaleOption[];
  makes: ScaleOption[];
  /** models per canonical make, capped (top 40 by part count). */
  modelsByMake: Record<string, ScaleOption[]>;
  /** v1.2.8: every RAW make spelling that folds into each canonical make, so a
   *  vehicle filter can build an exact parameterised IN-list (index-friendly)
   *  instead of a LIKE scan — and so "Hyundai" finds "Hyundai Motor India". */
  makeSpellings: Record<string, string[]>;
  computedAt: number;
  /** How long the cold computation took (ms) — shown in diagnostics. */
  computedMs: number;
}

export type CountsState = 'idle' | 'computing' | 'ready';

let countsMem: CatalogueCounts | null = null;
let countsState: CountsState = 'idle';
let countsPromise: Promise<CatalogueCounts | null> | null = null;

/** Snapshot for the UI: placeholder while `computing`, numbers when ready. */
export function getCountsSnapshot(): { state: CountsState; counts: CatalogueCounts | null } {
  return { state: countsState, counts: countsMem };
}

export function countsPlaceholder(): string { return '…'; }

/** Restore persisted counts when the fingerprint still matches. */
export async function readCachedCounts(fingerprint?: string): Promise<CatalogueCounts | null> {
  if (countsMem && (!fingerprint || countsMem.fingerprint === fingerprint)) return countsMem;
  try {
    const raw = await getSetting(SCALE_COUNTS_KEY, '').catch(() => '');
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CatalogueCounts;
    if (!parsed || parsed.payload !== SCALE_COUNTS_PAYLOAD) return null;
    if (fingerprint && parsed.fingerprint !== fingerprint) return null;
    if (!Array.isArray(parsed.categories) || !Array.isArray(parsed.makes) || !Array.isArray(parsed.brands)) return null;
    if (!parsed.makeSpellings || typeof parsed.makeSpellings !== 'object') parsed.makeSpellings = {};
    if (!parsed.modelsByMake || typeof parsed.modelsByMake !== 'object') parsed.modelsByMake = {};
    countsMem = parsed;
    countsState = 'ready';
    return parsed;
  } catch {
    return null;
  }
}

export async function writeCachedCounts(counts: CatalogueCounts): Promise<void> {
  countsMem = counts;
  countsState = 'ready';
  try { await setSetting(SCALE_COUNTS_KEY, JSON.stringify(counts)); } catch { /* best effort */ }
}

/** Test/owner hook: drop the cached counts (memory + disk). */
export async function invalidateCounts(): Promise<void> {
  countsMem = null; countsState = 'idle'; countsPromise = null;
  await setSetting(SCALE_COUNTS_KEY, '').catch(() => undefined);
}

function mergeCanon(rows: Array<{ value: string; count: number }>, canon: (raw: string) => string): ScaleOption[] {
  const map = new Map<string, number>();
  for (const r of rows) {
    const raw = String(r.value || '').trim();
    if (!raw) continue;
    const key = canon(raw) || raw;
    map.set(key, (map.get(key) || 0) + (Number(r.count) || 0));
  }
  return [...map.entries()]
    .map(([value, count]) => ({ value, count }))
    .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value));
}

/**
 * Cold computation of every picker count, using index-only GROUP BYs.
 *   * categories/brands: one indexed scan each, folded through the canonical
 *     taxonomy so merged-feed spellings never show as 3 near-duplicates;
 *   * makes/models: one pass over the compat→vehicles join (composite index);
 *   * nothing here loads part rows into JS — only (value, count) pairs.
 */
export async function computeCounts(
  db: ScaleDb,
  sch: ScaleSchema,
  opts: { canonCategory?: (raw: string) => string; canonBrand?: (raw: string) => string; canonMake?: (raw: string) => string; modelsPerMake?: number } = {},
): Promise<CatalogueCounts> {
  const started = Date.now();
  const canonCategory = opts.canonCategory || ((v: string) => String(v || '').trim());
  const canonBrand = opts.canonBrand || ((v: string) => String(v || '').trim());
  const canonMake = opts.canonMake || ((v: string) => String(v || '').trim());
  const modelsPerMake = Math.max(1, Math.min(200, Math.floor(opts.modelsPerMake ?? 40)));
  const fp = await catalogueFingerprint(db, sch);
  const fpParts = fingerprintParts();

  const groupCount = async (table: string, col: string | null): Promise<Array<{ value: string; count: number }>> => {
    if (!col) return [];
    try {
      const rows = await db.getAllAsync<{ value: string | null; n: number }>(
        `SELECT ${qi(col)} AS value, COUNT(*) AS n FROM ${qi(table)} WHERE ${qi(col)} IS NOT NULL AND TRIM(${qi(col)}) <> '' GROUP BY ${qi(col)}`,
      );
      return (rows || []).map((r) => ({ value: String(r.value || ''), count: Number(r.n) || 0 }));
    } catch { return []; }
  };

  const rawCategories = await groupCount('parts', sch.col.category);
  const rawBrands = await groupCount('parts', sch.col.brand);
  const categories = mergeCanon(rawCategories, canonCategory);
  const brands = mergeCanon(rawBrands, canonBrand);

  let makes: ScaleOption[] = [];
  let modelsByMake: Record<string, ScaleOption[]> = {};
  const makeSpellings: Record<string, string[]> = {};
  if (sch.vehicles.exists && sch.vehicles.make && sch.vehicles.id && sch.compat.exists && sch.compat.part && sch.compat.vehicle) {
    try {
      const mk = qi(sch.vehicles.make as string);
      const md = sch.vehicles.model ? qi(sch.vehicles.model) : `''`;
      const vid = qi(sch.vehicles.id as string);
      const cp = qi(sch.compat.part as string);
      const cv = qi(sch.compat.vehicle as string);
      // Makes: COUNT(DISTINCT part) per make — a part fitted to two models of
      // the same make is counted ONCE (the old sum-of-models double counted it).
      const makeRows = await db.getAllAsync<{ make: string | null; n: number }>(
        `SELECT v.${mk} AS make, COUNT(DISTINCT c.${cp}) AS n `
        + `FROM vehicles v JOIN compat c ON c.${cv} = v.${vid} `
        + `WHERE v.${mk} IS NOT NULL AND TRIM(v.${mk}) <> '' GROUP BY v.${mk}`,
      );
      const makeMap = new Map<string, number>();
      const spellingMap = new Map<string, string[]>();
      for (const r of makeRows || []) {
        const raw = String(r.make || '').trim();
        const make = canonMake(raw);
        if (!make) continue;
        makeMap.set(make, (makeMap.get(make) || 0) + (Number(r.n) || 0));
        if (!raw) continue;
        const list = spellingMap.get(make) || [];
        if (!list.includes(raw) && list.length < 24) list.push(raw);
        spellingMap.set(make, list);
      }
      for (const [make, list] of spellingMap) makeSpellings[make] = list;
      makes = [...makeMap.entries()].map(([value, count]) => ({ value, count }))
        .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value));
      // Models: same rule per (make, model), capped so the payload stays small.
      const modelRows = await db.getAllAsync<{ make: string | null; model: string | null; n: number }>(
        `SELECT v.${mk} AS make, v.${md} AS model, COUNT(DISTINCT c.${cp}) AS n `
        + `FROM vehicles v JOIN compat c ON c.${cv} = v.${vid} `
        + `WHERE v.${mk} IS NOT NULL AND TRIM(v.${mk}) <> '' AND v.${md} IS NOT NULL AND TRIM(v.${md}) <> '' `
        + `GROUP BY v.${mk}, v.${md} LIMIT 20000`,
      );
      const modelMap = new Map<string, Map<string, number>>();
      for (const r of modelRows || []) {
        const make = canonMake(String(r.make || ''));
        const model = String(r.model || '').trim();
        if (!make || !model) continue;
        const bucket = modelMap.get(make) || new Map<string, number>();
        bucket.set(model, (bucket.get(model) || 0) + (Number(r.n) || 0));
        modelMap.set(make, bucket);
      }
      for (const [make, bucket] of modelMap) {
        modelsByMake[make] = [...bucket.entries()]
          .map(([value, count]) => ({ value, count }))
          .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value))
          .slice(0, modelsPerMake);
      }
    } catch { /* counts are best-effort; the UI shows placeholders */ }
  }

  const counts: CatalogueCounts = {
    payload: SCALE_COUNTS_PAYLOAD,
    fingerprint: fp,
    parts: fpParts ? fpParts.parts : 0,
    compat: fpParts ? fpParts.compat : 0,
    images: fpParts ? fpParts.images : 0,
    vehicles: fpParts ? fpParts.vehicles : 0,
    categories, brands, makes, modelsByMake, makeSpellings,
    computedAt: Date.now(),
    computedMs: Date.now() - started,
  };
  return counts;
}

/**
 * Counts, cached: memory → persisted (fingerprint-checked) → compute.
 * `warm()` is fire-and-forget so a screen can paint placeholders first.
 */
export async function getCatalogueCounts(
  db: ScaleDb,
  sch: ScaleSchema,
  opts: Parameters<typeof computeCounts>[2] = {},
): Promise<CatalogueCounts> {
  const fp = await catalogueFingerprint(db, sch);
  if (countsMem && countsMem.fingerprint === fp) { countsState = 'ready'; return countsMem; }
  const restored = await readCachedCounts(fp);
  if (restored) return restored;
  countsState = 'computing';
  const computed = await computeCounts(db, sch, opts);
  await writeCachedCounts(computed);
  return computed;
}

/** Fire-and-forget warmup: never blocks first paint, never throws. */
export function warmCatalogueCounts(db: ScaleDb, sch: ScaleSchema, opts: Parameters<typeof computeCounts>[2] = {}): Promise<CatalogueCounts | null> {
  if (countsState === 'ready' && countsMem) return Promise.resolve(countsMem);
  if (countsPromise) return countsPromise;
  countsState = 'computing';
  countsPromise = getCatalogueCounts(db, sch, opts)
    .then((c) => { countsState = 'ready'; return c; })
    .catch(() => { countsState = 'idle'; countsPromise = null; return null; });
  return countsPromise;
}

// ── Plan inspection (tests assert indexes are used, not full scans) ──────────
export interface PlanRow { id: number; parent: number; detail: string }

export async function explainQueryPlan(db: ScaleDb, sql: string, params: unknown[] = []): Promise<string[]> {
  try {
    const rows = await db.getAllAsync<{ detail?: string }>(`EXPLAIN QUERY PLAN ${sql}`, params);
    return (rows || []).map((r) => String(r.detail || ''));
  } catch (e) {
    return [`EXPLAIN FAILED: ${e instanceof Error ? e.message : String(e)}`];
  }
}

/** True when every plan row is served by an index (no full table scan). */
export function planUsesIndexes(plan: string[], table = 'parts'): { ok: boolean; bad: string[] } {
  const bad = plan.filter((d) => {
    const s = d.toUpperCase();
    if (s.includes('USING INDEX') || s.includes('USING COVERING INDEX') || s.includes('USING INTEGER PRIMARY KEY')) return false;
    if (s.includes('SEARCH') && s.includes(' USING ')) return false;
    // A SCAN of a small auxiliary table (vehicles/compat slice) is acceptable,
    // a SCAN of the full parts table is not.
    if (s.startsWith('SCAN ' + table.toUpperCase()) || s.includes('SCAN ' + table.toUpperCase() + ' ')) return true;
    if (s === 'SCAN ' + table.toUpperCase()) return true;
    return false;
  });
  return { ok: bad.length === 0, bad };
}

// ── Adoption guard (never destroy an injected catalogue) ─────────────────────
export type AdoptDecision = 'adopt' | 'extract' | 'invalid';

/**
 * Decide what to do with a catalogue file that already exists on the device.
 *
 *  * 'adopt'   — a readable catalogue with ≥1 part. USE IT AS-IS. The owner's
 *                injected 202k database lands here; the app must never
 *                overwrite, truncate or re-seed it.
 *  * 'extract' — nothing usable is there; the bundled asset may be unpacked.
 *  * 'invalid' — a file exists but is not a catalogue (0 parts / unreadable);
 *                it is renamed aside, never deleted in place.
 */
export function classifyExistingCatalogue(exists: boolean, probe: { ok: boolean; parts: number; headerOk?: boolean }): AdoptDecision {
  if (!exists) return 'extract';
  if (probe.ok && probe.headerOk !== false && probe.parts > 0) return 'adopt';
  return 'invalid';
}

/** Human line stored in the status when an existing catalogue was adopted. */
export const ADOPTED_NOTE = 'Using the catalogue already on this phone';

// ── Why-matched reasons (guarded, derived from real scoring) ─────────────────
/**
 * Reasons a row matched, in plain English, derived ONLY from data the scoring
 * already produced. Never invents a reason: if nothing applies the row says
 * "Catalogue match". Always returns a non-empty array so a row can never crash
 * on `reasons[0]`.
 */
export function whyMatchedReasons(input: {
  exactCode?: string;
  prefixCode?: string;
  nameToken?: string;
  category?: string;
  brand?: string;
  make?: string;
  model?: string;
  year?: string;
  inStock?: boolean;
  existing?: string[];
}): string[] {
  const out: string[] = [];
  const push = (s: string) => { if (s && !out.includes(s)) out.push(s); };
  for (const r of input.existing || []) if (typeof r === 'string' && r.trim()) push(r);
  if (input.exactCode) push(`Exact part number ${input.exactCode}`);
  if (input.prefixCode) push(`Part number starts with ${input.prefixCode}`);
  if (input.nameToken) push(`Name contains “${input.nameToken}”`);
  if (input.category) push(`Category: ${input.category}`);
  if (input.brand) push(`Brand: ${input.brand}`);
  if (input.model) push(`Fits ${input.make ? `${input.make} ` : ''}${input.model}${input.year ? ` ${input.year}` : ''}`);
  else if (input.make) push(`Fits ${input.make}`);
  if (input.inStock) push('In stock');
  if (!out.length) push('Catalogue match');
  return out.slice(0, 5);
}

// ── Tiered, index-driven code search (Search Protocol v2 at 200k scale) ──────
/**
 * SQL for one tier of the code/name search. Every tier is a B-tree RANGE on an
 * indexed expression, so a tier-1..4 lookup never scans the 202k-row parts
 * table — the planner turns it into `SEARCH parts USING COVERING INDEX …`.
 * Parameters are always bound (never interpolated), so punctuation, quotes,
 * `%`, `_`, unicode or a 500-character paste cannot change the query shape.
 */
export interface TierQuery { tier: 1 | 2 | 3 | 4; label: string; sql: string; params: unknown[] }

/** Upper bound for a prefix range on a normalised string. */
export function prefixUpper(code: string): string {
  return `${code}\uffff`;
}

/**
 * Build the tiered queries for a query string.
 *   tier 1: normalised EXACT match on OEM / part number / barcode
 *   tier 2: normalised PREFIX on OEM / part number / barcode
 *   tier 3: normalised alphanumeric PREFIX on the name ("brakepad" → Brake Pad)
 *   tier 4: name token prefix, including word-boundary tokens ("pad" → "… pad …")
 * `select` is the caller's column list; `limit` bounds every tier.
 */
export function buildTierQueries(sch: ScaleSchema, rawQuery: string, select: string, limit = 60): TierQuery[] {
  const q = String(rawQuery || '').trim();
  if (q.length < 2) return [];
  const code = normCodeJs(q);
  const out: TierQuery[] = [];
  const codeCols = [sch.col.oem, sch.col.partNumber, sch.col.barcode].filter(Boolean) as string[];
  if (code.length >= 3 && codeCols.length) {
    const exact = codeCols.map((c) => `${normCodeSql(c)} = ?`).join(' OR ');
    out.push({ tier: 1, label: 'exact code', sql: `SELECT ${select} FROM parts WHERE (${exact}) LIMIT ${limit}`, params: codeCols.map(() => code) });
    const prefix = codeCols.map((c) => `(${normCodeSql(c)} >= ? AND ${normCodeSql(c)} < ?)`).join(' OR ');
    const prefParams: unknown[] = [];
    codeCols.forEach(() => prefParams.push(code, prefixUpper(code)));
    out.push({ tier: 2, label: 'code prefix', sql: `SELECT ${select} FROM parts WHERE (${prefix}) LIMIT ${limit}`, params: prefParams });
  }
  if (sch.col.name && code.length >= 4 && /^[A-Z0-9]+$/.test(code)) {
    const expr = normCodeSql(sch.col.name);
    out.push({
      tier: 3, label: 'normalised name prefix',
      sql: `SELECT ${select} FROM parts WHERE (${expr} >= ? AND ${expr} < ?) LIMIT ${limit}`,
      params: [code, prefixUpper(code)],
    });
  }
  if (sch.col.name) {
    const expr = normNameSql(sch.col.name);
    const tokens = q.toLowerCase().split(/[^a-z0-9\u0900-\u097f]+/).filter((t) => t.length >= 3).slice(0, 3);
    if (tokens.length) {
      const clauses: string[] = [];
      const params: unknown[] = [];
      for (const t of tokens) {
        clauses.push(`(${expr} >= ? AND ${expr} < ?)`);
        params.push(t, prefixUpper(t));
        clauses.push(`(${expr} >= ? AND ${expr} < ?)`);
        params.push(` ${t}`, prefixUpper(` ${t}`));
      }
      out.push({ tier: 4, label: 'name token', sql: `SELECT ${select} FROM parts WHERE (${clauses.join(' OR ')}) LIMIT ${limit}`, params });
    }
  }
  return out;
}

/** Run the tiers in order and return the tier of each row id (exact > prefix > token). */
export function tierRankMap(results: Array<{ tier: number; ids: string[] }>): Map<string, number> {
  const map = new Map<string, number>();
  for (const r of results) {
    for (const id of r.ids) {
      const cur = map.get(id);
      if (cur === undefined || r.tier < cur) map.set(id, r.tier);
    }
  }
  return map;
}

/** Human reason for a tier (never invented — it states exactly which tier hit). */
export function tierReason(tier: number, code: string): string {
  switch (tier) {
    case 1: return `Exact part number ${code}`;
    case 2: return `Part number starts with ${code}`;
    case 3: return `Name matches “${code}”`;
    case 4: return 'Name word match';
    default: return 'Catalogue match';
  }
}
