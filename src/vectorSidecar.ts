// ── Precomputed vector sidecar (Feature 6, v1.2.1+) ─────────────────────────
// The catalogue is embedded OFFLINE (tools/generate-vectors.py) into a
// versioned sidecar: int8 vectors (384 B/row, row-major) + a JSON manifest.
// This module is the runtime half:
//
//   * manifest validation (model id, dim, row cap, byte cap, catalogue stamp)
//   * chunked loading with an FNV-1a full-file checksum (fast on-device;
//     SHA-256 is recorded in the manifest and verified at generation time by
//     the script — a pure-TS SHA-256 over ~40 MB would stall the JS thread)
//   * RAM/size guard maths, checked BEFORE anything is loaded
//   * prefilter-rerank: Search v2 (semantic.ts) ranks first; embeddings only
//     reorder WITHIN the same (exact-code, part-type-tier, model) bucket with
//     a bounded blend, so a wrong part type can never be promoted and an
//     exact code can never be displaced — structurally, not by tuning.
//
// Row order contract: vectors.bin row i belongs to the i-th catalogue row in
// `ORDER BY id ASC` order — the same order the catalogue stamp is computed
// over. Any mismatch changes the stamp and the sidecar is refused.

import { EMBEDDING_CAPS, EMBEDDING_MODEL, cosineInt8, quantizeToInt8 } from './embeddings';
import type { ScoredPart } from './semantic';

export const SIDECAR_FORMAT_VERSION = 1;
/** Sidecar byte cap (120k rows × 384 B = 46 MB; headroom for the manifest). */
export const SIDECAR_MAX_BYTES = 64_000_000;
/** Max score points embeddings may add inside one bucket. Bucket gaps in
 *  Search v2 are ≥ 50 points (exact 1000/900/850, fitment 200/150, part-type
 *  250/75), so a 30-point blend can reorder neighbours but never cross tiers. */
export const RERANK_BLEND_MAX = 30;
/** Cosine at/above which a result earns the 'Semantic match' explanation. */
export const SEMANTIC_MATCH_COSINE = 0.6;

// ── FNV-1a (32-bit) + UTF-8 (shared JS/Python stamp contract) ───────────────

export function fnv1a32(bytes: Uint8Array, seed = 0x811c9dc5): number {
  let h = seed >>> 0;
  for (let i = 0; i < bytes.length; i++) {
    h ^= bytes[i];
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

export function fnv1aHex(bytes: Uint8Array): string {
  return fnv1a32(bytes).toString(16).padStart(8, '0');
}

/** UTF-8 encode without TextEncoder (Hermes-safe, deterministic). */
export function utf8Bytes(s: string): Uint8Array {
  const out: number[] = [];
  for (let i = 0; i < s.length; i++) {
    let cp = s.charCodeAt(i);
    if (cp >= 0xd800 && cp <= 0xdbff && i + 1 < s.length) {
      const lo = s.charCodeAt(i + 1);
      if (lo >= 0xdc00 && lo <= 0xdfff) { cp = 0x10000 + ((cp - 0xd800) * 0x400 + (lo - 0xdc00)); i++; }
    }
    if (cp < 0x80) out.push(cp);
    else if (cp < 0x800) out.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f));
    else if (cp < 0x10000) out.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
    else out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
  }
  return Uint8Array.from(out);
}

// ── Catalogue document template + stamp (must match tools/generate-vectors.py)

export interface CatalogueDocFields {
  id: string;
  name?: string;
  brand?: string;
  category?: string;
  type?: string;
  oem?: string;
  partNumber?: string;
}

/** The exact text embedded per catalogue row. Field order is contractual. */
export function catalogueDocText(f: CatalogueDocFields): string {
  return [f.name, f.brand, f.category, f.type, f.oem, f.partNumber]
    .map((v) => (v || '').trim())
    .filter(Boolean)
    .join(' ');
}

/** Canonical per-row stamp line (id + every doc-template field). */
export function catalogueStampLine(f: CatalogueDocFields): string {
  return [f.id, f.oem, f.partNumber, f.name, f.brand, f.category, f.type]
    .map((v) => (v || '').trim())
    .join('\x1f') + '\n';
}

/** Stamp over rows already ordered by id ASC. */
export function catalogueStamp(rows: CatalogueDocFields[]): string {
  const all = rows.map(catalogueStampLine).join('');
  return fnv1aHex(utf8Bytes(all));
}

/**
 * Streaming variant of catalogueStamp(): FNV-1a is incremental, so a caller
 * can feed the catalogue in bounded chunks (LIMIT/OFFSET pages) instead of
 * materialising all 106,227 rows in one array. Identical output to
 * catalogueStamp() over the same rows in the same order (unit-tested).
 */
export class CatalogueStampBuilder {
  private h = 0x811c9dc5;
  private count = 0;
  add(rows: CatalogueDocFields[]): void {
    for (const r of rows || []) {
      this.h = fnv1a32(utf8Bytes(catalogueStampLine(r)), this.h);
      this.count += 1;
    }
  }
  get rows(): number {
    return this.count;
  }
  hex(): string {
    return (this.h >>> 0).toString(16).padStart(8, '0');
  }
}

// ── Manifest ─────────────────────────────────────────────────────────────────

export interface VectorSidecarManifest {
  formatVersion: number;
  modelId: string;
  dim: number;
  rows: number;
  catalogueStamp: string;
  vectorsBytes: number;
  /** FNV-1a hex of vectors.bin — verified at runtime load. */
  vectorsFnv1a: string;
  /** SHA-256 of vectors.bin — verified at generation time by the script. */
  vectorsSha256: string;
  generatedAt: string;
  docTemplate: string;
  idOrder: string;
}

export interface SidecarValidation {
  ok: boolean;
  reason: string;
}

export function validateSidecarManifest(
  m: VectorSidecarManifest | null | undefined,
  opts: { catalogueStamp: string; maxRows?: number; maxBytes?: number },
): SidecarValidation {
  const maxRows = opts.maxRows ?? EMBEDDING_CAPS.maxVectors;
  const maxBytes = opts.maxBytes ?? SIDECAR_MAX_BYTES;
  if (!m || typeof m !== 'object') return { ok: false, reason: 'Vector sidecar manifest missing or unreadable.' };
  if (m.formatVersion !== SIDECAR_FORMAT_VERSION) return { ok: false, reason: `Sidecar format v${m.formatVersion} not supported (expected v${SIDECAR_FORMAT_VERSION}).` };
  if (m.modelId !== EMBEDDING_MODEL.id) return { ok: false, reason: `Sidecar was embedded with ${m.modelId || 'an unknown model'} — expected ${EMBEDDING_MODEL.id}.` };
  if (m.dim !== EMBEDDING_MODEL.dim) return { ok: false, reason: `Sidecar dim ${m.dim} does not match the model (${EMBEDDING_MODEL.dim}).` };
  const rows = Math.floor(Number(m.rows) || 0);
  if (rows <= 0) return { ok: false, reason: 'Sidecar carries no vector rows.' };
  if (rows > maxRows) return { ok: false, reason: `Sidecar has ${rows.toLocaleString()} rows — over the ${maxRows.toLocaleString()} cap.` };
  const bytes = Math.floor(Number(m.vectorsBytes) || 0);
  if (bytes !== rows * m.dim) return { ok: false, reason: `Sidecar size ${bytes} B does not equal rows × dim (${rows} × ${m.dim}).` };
  if (bytes > maxBytes) return { ok: false, reason: `Sidecar is ${(bytes / 1e6).toFixed(1)} MB — over the ${(maxBytes / 1e6).toFixed(0)} MB cap.` };
  if (!m.catalogueStamp) return { ok: false, reason: 'Sidecar manifest has no catalogue stamp.' };
  if (m.catalogueStamp !== opts.catalogueStamp) return { ok: false, reason: 'Vector sidecar is stale for the current catalogue — regenerate it (tools/generate-vectors.py).' };
  if (!/^[0-9a-f]{8}$/i.test(m.vectorsFnv1a || '')) return { ok: false, reason: 'Sidecar manifest checksum is missing or malformed.' };
  return { ok: true, reason: 'Sidecar manifest valid for the current catalogue.' };
}

// ── RAM / size guard ─────────────────────────────────────────────────────────

export interface FootprintEstimate {
  vectorsBytes: number;
  /** ORT session + weights. Lower bound ≈ model file size; the 220 MB budget
   *  leaves headroom for runtime overhead above this floor. */
  sessionBytes: number;
  cacheBytes: number;
  totalBytes: number;
}

export function estimateFootprint(opts: {
  modelBytes: number;
  rows: number;
  cacheEntries?: number;
  dim?: number;
}): FootprintEstimate {
  const dim = opts.dim ?? EMBEDDING_MODEL.dim;
  const rows = Math.max(0, Math.floor(opts.rows));
  const vectorsBytes = rows * dim;
  const sessionBytes = Math.max(0, Math.floor(opts.modelBytes));
  const cacheBytes = Math.max(0, Math.floor(opts.cacheEntries ?? QUERY_CACHE_ENTRIES)) * dim * 4;
  return { vectorsBytes, sessionBytes, cacheBytes, totalBytes: vectorsBytes + sessionBytes + cacheBytes };
}

export const QUERY_CACHE_ENTRIES = 256;

export function checkFootprint(est: FootprintEstimate, budgetMb: number): SidecarValidation {
  const budgetBytes = Math.floor(budgetMb) * 1_000_000;
  if (est.totalBytes > budgetBytes) {
    return {
      ok: false,
      reason: `Embeddings footprint ≈${(est.totalBytes / 1e6).toFixed(1)} MB exceeds the ${budgetMb} MB budget — staying on Search v2.`,
    };
  }
  return { ok: true, reason: `Embeddings footprint ≈${(est.totalBytes / 1e6).toFixed(1)} MB within the ${budgetMb} MB budget.` };
}

// ── Chunked loader (injected reader; production wiring in embeddingSearch.ts)

export interface LoadedSidecar {
  ok: boolean;
  reason: string;
  /** rows[i] = int8 vector for the i-th catalogue row (id ASC). */
  rows: Int8Array[] | null;
}

export async function loadSidecarVectors(opts: {
  manifest: VectorSidecarManifest | null | undefined;
  catalogueStamp: string;
  readChunk: (offset: number, length: number) => Promise<Uint8Array>;
  chunkBytes?: number;
}): Promise<LoadedSidecar> {
  const v = validateSidecarManifest(opts.manifest, { catalogueStamp: opts.catalogueStamp });
  if (!v.ok || !opts.manifest) return { ok: false, reason: v.reason, rows: null };
  const m = opts.manifest;
  const chunk = Math.max(64 * 1024, Math.floor(opts.chunkBytes ?? 1_000_000));
  const buf = new Uint8Array(m.vectorsBytes);
  let h = 0x811c9dc5;
  try {
    for (let off = 0; off < m.vectorsBytes; off += chunk) {
      const len = Math.min(chunk, m.vectorsBytes - off);
      const part = await opts.readChunk(off, len);
      if (!part || part.length !== len) return { ok: false, reason: 'Vector sidecar read returned a short chunk — refusing a partial index.', rows: null };
      buf.set(part, off);
      h = fnv1a32(part, h);
    }
  } catch {
    return { ok: false, reason: 'Vector sidecar could not be read — staying on Search v2.', rows: null };
  }
  const actual = (h >>> 0).toString(16).padStart(8, '0');
  if (actual !== m.vectorsFnv1a.toLowerCase()) {
    return { ok: false, reason: 'Vector sidecar checksum mismatch — the file is corrupt or truncated. Regenerate it.', rows: null };
  }
  const rows: Int8Array[] = [];
  for (let i = 0; i < m.rows; i++) {
    rows.push(new Int8Array(buf.buffer, i * m.dim, m.dim));
  }
  return { ok: true, reason: `Loaded ${m.rows.toLocaleString()} vectors (${(m.vectorsBytes / 1e6).toFixed(1)} MB).`, rows };
}

// ── Prefilter-rerank (Search v2 first; embeddings only within a bucket) ─────

/** True when the query has Latin letters/digits the English model can read.
 *  Devanagari-only (or symbol-only) queries skip reranking entirely. */
export function hasLatinAlnum(text: string): boolean {
  return /[a-z0-9]/i.test(text || '');
}

export interface RerankOptions {
  queryText?: string;
  blendMax?: number;
}

/**
 * Reorder a Search v2 ranking with embedding similarity — safely:
 *   1. The input list is the prefiltered candidate set (exact codes, part-type
 *      gate, fitment tiers already applied by rankCatalogueParts). Rerank
 *      never adds or removes candidates.
 *   2. Sort keys are the SAME first three as rankCatalogueParts
 *      (exactMatch → partTypeTier → modelMatch), so embeddings cannot promote
 *      a wrong part type or displace an exact code — by construction.
 *   3. Inside a bucket, score gains at most blendMax (30) points from cosine,
 *      less than every Search v2 tier gap (≥ 50).
 *   4. Exact-code matches get no cosine boost at all (order preserved).
 *   5. Candidates without a vector row keep their Search v2 score.
 */
export function rerankWithEmbeddings(
  ranked: ScoredPart[],
  queryVec: Float32Array | null | undefined,
  rowFor: (partId: string) => Int8Array | undefined,
  opts: RerankOptions = {},
): ScoredPart[] {
  if (!ranked.length || !queryVec || !queryVec.length) return ranked;
  if (!hasLatinAlnum(opts.queryText ?? '')) return ranked;
  const blendMax = Math.max(0, Math.floor(opts.blendMax ?? RERANK_BLEND_MAX));
  const q = quantizeToInt8(queryVec);
  const decorated = ranked.map((r, idx) => {
    const row = rowFor(r.part.id);
    const cos = row ? cosineInt8(q, row) : 0;
    const blended = r.exactMatch ? r.score : r.score + blendMax * Math.max(0, cos);
    return { r, idx, cos, blended };
  });
  decorated.sort((a, b) =>
    Number(b.r.exactMatch || false) - Number(a.r.exactMatch || false)
    || (a.r.partTypeTier ?? 2) - (b.r.partTypeTier ?? 2)
    || Number(b.r.modelMatch || false) - Number(a.r.modelMatch || false)
    || b.blended - a.blended
    || a.idx - b.idx);
  return decorated.map((d) => {
    if (d.cos >= SEMANTIC_MATCH_COSINE && !d.r.reasons.includes('Semantic match')) {
      return { ...d.r, reasons: [...d.r.reasons, 'Semantic match'] };
    }
    return d.r;
  });
}
