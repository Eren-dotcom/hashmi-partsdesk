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
  normalizeCatalogueFilters, normalizePartCode, parseCatalogueQuery, parseYearRange, partMatchesFilters,
  rankCatalogueParts, resolveCatalogueFilters, tokenizeText,
  type AppliedCatalogueFilter, type CatalogueFilterInput, type CatalogueFilterState, type CatalogueKnownValues,
  type CataloguePart, type CompatRow, type ParsedQuery, type ScoredPart, type YearRange,
} from './semantic';

declare function require(id: string): any;
import type { LookupDraft } from './lookup';
export { cataloguePartToDraft } from './semantic';

// ── Status ────────────────────────────────────────────────────────────────────
export type CatalogueStage = 'idle' | 'extracting' | 'validating' | 'ready' | 'invalid' | 'error';
export interface CatalogueStatus {
  stage: CatalogueStage;
  progress: number; // 0..1 during extraction
  count: number; // live parts count when ready
  error: string;
  marker: string;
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
  };
  hasFts: boolean;
  vehicles: { exists: boolean; id: string | null; make: string | null; model: string | null; year: string | null; yearFrom: string | null; yearTo: string | null; engine: string | null; fuel: string | null };
  compat: { exists: boolean; part: string | null; vehicle: string | null; year: string | null; yearFrom: string | null; yearTo: string | null };
}

let dbHandle: CatalogueDbLike | null = null;
let schema: SchemaMap | null = null;
let countCache: number | null = null;
let facetsCache: CatalogueFacets | null = null;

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
  };
  const vehiclesCols = await tableCols('vehicles');
  const compatCols = await tableCols('compat');
  let hasFts = false;
  try {
    const ftsRow = await db.getFirstAsync<{ sql?: string }>(
      "SELECT sql FROM sqlite_master WHERE type='table' AND name='parts_fts'",
    );
    hasFts = !!ftsRow && /fts5/i.test(String(ftsRow.sql || ''));
  } catch { hasFts = false; }
  return {
    partsCols,
    col,
    hasFts,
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
    },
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
    imageUrl: asStr(r.image),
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
  };
}

function partSelectList(s: SchemaMap): string {
  const f = (col: string | null, aliasName: string, dflt = "''") =>
    col ? `${qi(col)} AS ${qi(aliasName)}` : `${dflt} AS ${qi(aliasName)}`;
  const idExpr = s.col.id ? qi(s.col.id) : 'rowid';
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

/** Clears the stored marker + cached handle so the next ensure re-extracts. */
export async function reextractCatalogue(): Promise<CatalogueStatus> {
  ensurePromise = null;
  dbHandle = null;
  schema = null;
  countCache = null;
  await setSetting(MARKER_KEY, '').catch(() => undefined);
  setStatus({ stage: 'idle', progress: 0, error: '' });
  return ensureCatalogue();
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
    // One-time index build on the extracted copy (89k rows: brand/category/
    // type/oem/part-no/barcode + vehicle/compat lookups). Guarded — on a
    // read-only filesystem or tiny placeholder DB this is a harmless no-op.
    await ensureCatalogueIndexes(schema, st.marker).catch(() => undefined);
    // Read-tuned session pragmas (safe under query_only): bigger page cache
    // for repeated filtered scans over 89k rows, temp tables in RAM.
    await raw.execAsync('PRAGMA query_only = ON; PRAGMA cache_size = -16000; PRAGMA temp_store = MEMORY;').catch(() => undefined);
    dbHandle = raw as unknown as CatalogueDbLike;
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

/** Test hook: inject a DB handle (better-sqlite3 shim in the harness). */
export function __setCatalogueDbForTests(db: CatalogueDbLike | null): void {
  dbHandle = db;
  schema = null;
  countCache = null;
  facetsCache = null;
}
export function __resetCatalogueForTests(): void {
  dbHandle = null;
  schema = null;
  countCache = null;
  facetsCache = null;
  ensurePromise = null;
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
}
export interface CatalogueSearchResult {
  total: number;
  items: ScoredPart[];
  parsed: ParsedQuery;
  appliedFilters: CatalogueFilterState;
  chips: AppliedCatalogueFilter[];
}

const CANDIDATE_CAP = 400;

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

export async function searchCatalogueSemantic(query: string, opts: CatalogueSearchOptions = {}): Promise<CatalogueSearchResult> {
  const rawParsed = parseCatalogueQuery(query);
  const opened = await openCatalogueDb();
  if (!opened) return { total: 0, items: [], parsed: rawParsed, appliedFilters: {}, chips: [] };
  const { db, schema: sch } = opened;
  const limit = Math.max(1, Math.min(100, opts.limit ?? 30));
  const offset = Math.max(0, opts.offset ?? 0);

  // Known facet values (cached) let free text be mined for part brands/types.
  let known: CatalogueKnownValues = {};
  try {
    const f = await getCatalogueFacets();
    known = { partBrands: f.partBrands, types: f.types, vehicleBrands: f.vehicleBrands, models: f.models, fuels: f.fuels };
  } catch { /* text mining falls back to dictionary year/vehicle only */ }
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
        if (explicit.vehicleBrand && sch.vehicles.make) { conds.push(`v.${qi(sch.vehicles.make)} = ? COLLATE NOCASE`); cp.push(explicit.vehicleBrand); }
        if (conds.length) {
          const vid = sch.vehicles.id || 'rowid';
          vParts.push(`EXISTS (SELECT 1 FROM compat c JOIN vehicles v ON v.${qi(vid)} = c.${qi(sch.compat.vehicle as string)} WHERE c.${qi(sch.compat.part as string)} = parts.${qi(sch.col.id as string)} AND (${conds.join(' AND ')}))`);
          vParams.push(...cp);
        }
      }
      if (explicit.model && sch.col.fitmentText) { vParts.push(`${qi(sch.col.fitmentText)} LIKE ?`); vParams.push(`%${explicit.model}%`); }
      if (explicit.vehicleBrand && sch.col.fitmentText) { vParts.push(`${qi(sch.col.fitmentText)} LIKE ?`); vParams.push(`%${explicit.vehicleBrand}%`); }
      if (vParts.length) { baseWhere.push(`(${vParts.join(' OR ')})`); baseParams.push(...vParams); }
    }

    if (filters.type) {
      const cols = Array.from(new Set([sch.col.category, sch.col.type, sch.col.subcategory].filter(Boolean) as string[]));
      if (cols.length) {
        baseWhere.push(`(${cols.map((c) => `${qi(c)} = ? COLLATE NOCASE`).join(' OR ')})`);
        cols.forEach(() => baseParams.push(filters.type));
      }
    }
    if (filters.partBrand && sch.col.brand) {
      baseWhere.push(`${qi(sch.col.brand)} = ? COLLATE NOCASE`);
      baseParams.push(filters.partBrand);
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

    let rows: RawPartRow[] = [];
    const ftsQuery = sch.hasFts ? buildFtsQuery(parsed) : '';
    if (sch.hasFts && ftsQuery) {
      const sql = `SELECT ${partSelectList(sch)} FROM parts_fts JOIN parts ON parts.${qi(sch.col.id || 'rowid')} = parts_fts.rowid` +
        ` WHERE parts_fts MATCH ?${where.length ? ` AND ${where.join(' AND ')}` : ''} ORDER BY rank LIMIT ${CANDIDATE_CAP}`;
      try {
        rows = await db.getAllAsync<RawPartRow>(sql, [ftsQuery, ...params]);
      } catch {
        rows = [];
      }
    }
    if (!rows.length) {
      // LIKE fallback (no FTS table, empty FTS result, or FTS error): bounded
      // token AND across name/brand/OEM/part-number columns.
      const likeWhere = [...where];
      const likeParams = [...params];
      const searchCols = [sch.col.name, sch.col.brand, sch.col.oem, sch.col.partNumber, sch.col.barcode, sch.col.hindiAlias].filter(Boolean) as string[];
      const tokens = parsed.partTokens.length ? parsed.partTokens : tokenizeText(query);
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
      const poolCols = [sch.col.name, sch.col.brand, sch.col.oem, sch.col.partNumber, sch.col.barcode].filter(Boolean) as string[];
      for (const t of parsed.partTokens) {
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

    const parts = rows.map(mapPartRow);
    await enrichFitment(db, sch, parts);

    const exactCode = rawParsed.isCodeLike ? normalizePartCode((query || '').trim()) : '';
    let ranked = rankCatalogueParts(parsed, parts, { exactCode, inStockKeys: opts.inStockKeys });
    // Browse mode (filters only, no text): ranking has nothing to score —
    // return the filtered rows as-is instead of an empty result.
    if (!parsed.partTokens.length && !exactCode && !ranked.length && parts.length) {
      ranked = parts.map((part) => ({
        part,
        score: 1,
        reasons: ['Catalogue'],
        inStockLabel: opts.inStockKeys && [part.oem, part.partNumber, part.barcode].map(normalizePartCode).some((k) => k && opts.inStockKeys!.has(k)) ? 'In stock' : null,
      }));
    }

    // SHOP PRICE OVERRIDE: annotate ranked parts that are also in local
    // inventory with the shop's own price (inventory price always beats the
    // catalogue price in every UI that shows both).
    if (opts.inventoryByCode && opts.inventoryByCode.size) {
      for (const r of ranked) {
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

    // Authoritative shared filter check (explicit + text-parsed, AND across
    // Year / Type / Model / Part brand / Vehicle brand).
    if (hasCatalogueFilters(filters)) {
      ranked = ranked.filter((r) => partMatchesFilters(r.part, filters));
    }

    return { total: ranked.length, items: ranked.slice(offset, offset + limit), parsed, appliedFilters: filters, chips: merged.chips };
  } catch {
    return empty;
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
}

export async function getCatalogueFacets(): Promise<CatalogueFacets> {
  const empty: CatalogueFacets = { categories: [], types: [], brands: [], partBrands: [], makes: [], vehicleBrands: [], models: [], years: [], fuels: [] };
  if (facetsCache) return facetsCache;
  // Persisted facets (optimization 4): the DISTINCT scans run once per
  // catalogue file, then restore instantly on later launches/chip opens.
  // Keyed by bundle marker + row count so a swapped asset recomputes.
  try {
    const st0 = getCatalogueStatus();
    if (st0.marker) {
      const saved = await getSetting(FACETS_PERSIST_KEY, '').catch(() => '');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (parsed && parsed.marker === st0.marker && parsed.count === st0.count && parsed.facets) {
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
  const categories = await distinct('parts', sch.col.category);
  const brands = await distinct('parts', sch.col.brand);
  const makes = await distinct('vehicles', sch.vehicles.make);
  const models = await distinct('vehicles', sch.vehicles.model);
  const typeSet = new Set<string>();
  categories.forEach((v) => typeSet.add(v));
  (await distinct('parts', sch.col.type)).forEach((v) => typeSet.add(v));
  (await distinct('parts', sch.col.subcategory)).forEach((v) => typeSet.add(v));
  const types = Array.from(typeSet).sort((a, b) => a.localeCompare(b));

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
  const out: CatalogueFacets = {
    categories, types, brands, partBrands: brands, makes, vehicleBrands: makes, models, years, fuels,
  };
  facetsCache = out;
  try {
    const st1 = getCatalogueStatus();
    if (st1.marker) {
      await setSetting(FACETS_PERSIST_KEY, JSON.stringify({ marker: st1.marker, count: st1.count, facets: out })).catch(() => undefined);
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

export async function getCataloguePartDetail(id: string): Promise<CatalogueDetail | null> {
  const opened = await openCatalogueDb();
  if (!opened || !id) return null;
  const { db, schema: sch } = opened;
  try {
    const idExpr = sch.col.id ? qi(sch.col.id) : 'rowid';
    const rows = await db.getAllAsync<RawPartRow>(
      `SELECT ${partSelectList(sch)} FROM parts WHERE ${idExpr} = ? LIMIT 1`, [id],
    );
    if (!rows.length) return null;
    const part = mapPartRow(rows[0]);

    // Full compatibility list.
    if (sch.compat.exists && sch.compat.part && sch.compat.vehicle && sch.vehicles.exists) {
      const vid = sch.vehicles.id || 'rowid';
      const expr = (c: string | null) => (c ? `v.${qi(c)}` : "''");
      const cexpr = (c: string | null) => (c ? `c.${qi(c)}` : "''");
      try {
        const crows = await db.getAllAsync<RawPartRow>(
          `SELECT ${expr(sch.vehicles.make)} AS make, ${expr(sch.vehicles.model)} AS model, ${expr(sch.vehicles.year)} AS year, ${expr(sch.vehicles.yearFrom)} AS year_from, ${expr(sch.vehicles.yearTo)} AS year_to, ${cexpr(sch.compat.year)} AS cyear, ${cexpr(sch.compat.yearFrom)} AS cyear_from, ${cexpr(sch.compat.yearTo)} AS cyear_to, ${expr(sch.vehicles.engine)} AS engine, ${expr(sch.vehicles.fuel)} AS fuel
           FROM compat c JOIN vehicles v ON v.${qi(vid)} = c.${qi(sch.compat.vehicle)}
           WHERE c.${qi(sch.compat.part)} = ? ORDER BY 1, 2 LIMIT 500`,
          [id],
        );
        part.compat = (crows || []).map((r) => ({
          make: asStr(r.make), model: asStr(r.model),
          year: asStr(r.year) || asStr(r.cyear),
          engine: asStr(r.engine), fuel: asStr(r.fuel),
          yearFrom: asStr(r.year_from) || asStr(r.cyear_from) || undefined,
          yearTo: asStr(r.year_to) || asStr(r.cyear_to) || undefined,
        }));
        for (const c of part.compat) {
          if (c.model && !part.fitModels.includes(c.model)) part.fitModels.push(c.model);
          if (c.make && !part.fitMakes.includes(c.make)) part.fitMakes.push(c.make);
        }
      } catch { /* compat list is best-effort */ }
    }

    // Similar / alternate parts: same category (prefer other brands), then
    // same OEM family (normalised prefix) — merged, de-duplicated, labelled.
    const similar: CatalogueSimilar[] = [];
    const seen = new Set<string>([part.id]);
    const pushSimilar = (list: CataloguePart[], why: string) => {
      for (const p of list) {
        if (seen.has(p.id)) continue;
        seen.add(p.id);
        const w = p.brand && part.brand && normalizePartCode(p.brand) !== normalizePartCode(part.brand)
          ? `${why} · alternate brand`
          : why;
        similar.push({ part: p, why: w });
        if (similar.length >= 16) return;
      }
    };
    if (part.category && sch.col.category) {
      try {
        const srows = await db.getAllAsync<RawPartRow>(
          `SELECT ${partSelectList(sch)} FROM parts WHERE ${qi(sch.col.category)} = ? COLLATE NOCASE AND ${idExpr} <> ? LIMIT 40`,
          [part.category, id],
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
          `SELECT ${partSelectList(sch)} FROM parts WHERE substr(${normExpr(sch.col.oem)}, 1, 5) = ? AND ${idExpr} <> ? LIMIT 12`,
          [prefix, id],
        );
        pushSimilar((srows || []).map(mapPartRow), 'Same OEM family');
      } catch { /* best-effort */ }
    }

    return { part, similar };
  } catch {
    return null;
  }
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
    return data.map((r: Record<string, unknown>) => mapPartRow(r));
  } catch {
    return [];
  }
}

export type { LookupDraft };
