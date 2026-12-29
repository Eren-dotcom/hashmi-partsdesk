// ── Offline embeddings adapter (Feature 6, GUARDED) ─────────────────────────
// Status: the deterministic semantic layer in semantic.ts (synonyms, fuzzy,
// symptom intents) is the ACTIVE search mode. Real on-device embeddings are
// behind this adapter and only switch on when EVERY guard passes:
//   kill-switch off + a bundled int8 model asset within the size cap +
//   a native runtime in a dev build (ONNX/TFLite — NOT Expo Go) +
//   precomputed vectors within cap + RAM budget.
// With today's build (no model asset, no runtime) resolveSearchMode returns
// 'fallback' with explicit reasons — the UI labels the mode honestly and
// never calls keyword search "AI embeddings". See EMBEDDINGS.md for the
// measured maths (MiniLM-L6-v2 int8 ≈ 23 MB, 384-dim, Apache-2.0; vectors
// at 384 B/row int8: 89,084 rows ≈ 34.2 MB, 106,227 rows ≈ 40.8 MB).

export const EMBEDDING_MODEL = {
  id: 'sentence-transformers/all-MiniLM-L6-v2',
  dim: 384,
  licence: 'Apache-2.0',
  /** int8 ONNX file size reported by public artifacts (≈23 MB). */
  expectedInt8Bytes: 23_000_000,
} as const;

/** Hard caps. Exceeding any one keeps the app on the fallback layer. */
export const EMBEDDING_CAPS = {
  /** Bundled model asset must be ≤ this many bytes. */
  maxModelBytes: 32_000_000,
  /** …and at least this (a sane int8 MiniLM cannot be a few hundred KB). */
  minModelBytes: 5_000_000,
  /** Precomputed vectors carried on-device (int8 rows). */
  maxVectors: 120_000,
  /** Lazy inventory indexing bound (rows embedded on-device). */
  maxLazyIndex: 20_000,
  /** Query embedding wall-clock budget; overruns fall back for that query. */
  queryTimeoutMs: 1500,
  /** Model + index resident budget on low-end devices. */
  ramBudgetMb: 220,
} as const;

/** int8 bytes per vector row = dim × 1 byte. */
export const VECTOR_BYTES_PER_ROW = EMBEDDING_MODEL.dim;

/** On-device storage for n int8 vectors (the numbers quoted in reports). */
export function vectorStorageBytes(rows: number): number {
  return Math.max(0, Math.floor(rows)) * VECTOR_BYTES_PER_ROW;
}

/** Environment facts the RN shell supplies. Absent facts = not available. */
export interface EmbeddingEnv {
  /** Owner kill-switch: true forces the fallback layer immediately. */
  killSwitch?: boolean;
  /** Bundled model asset size in bytes, or null when no asset is bundled. */
  modelAssetBytes?: number | null;
  /** True only in a dev build with ONNX Runtime / TFLite linked. */
  runtimeAvailable?: boolean;
  /** Precomputed vector rows available on-device (0 = none bundled). */
  vectorRows?: number;
  /** Device RAM budget override (MB); defaults to the cap. */
  ramBudgetMb?: number;
}

/** Today's reality: no asset bundled, no native runtime in the build. */
export function defaultEmbeddingEnv(): EmbeddingEnv {
  return { killSwitch: false, modelAssetBytes: null, runtimeAvailable: false, vectorRows: 0 };
}

export type SearchMode = 'embeddings' | 'fallback';

export interface SearchModeVerdict {
  mode: SearchMode;
  /** Every guard verdict, so the UI/report can state exactly why. */
  reasons: string[];
}

/**
 * Decide the active search mode. Embeddings win ONLY when all guards pass;
 * otherwise the enhanced semantic fallback runs (synonyms + fuzzy + symptom
 * intents) and exact part-number search keeps its current behaviour.
 */
export function resolveSearchMode(env: EmbeddingEnv): SearchModeVerdict {
  const reasons: string[] = [];
  if (env.killSwitch) reasons.push('Kill-switch is ON — embeddings disabled by owner setting.');
  const asset = env.modelAssetBytes ?? null;
  if (asset == null) reasons.push('No embedding model asset bundled (expected int8 ONNX ≈23 MB).');
  else if (asset > EMBEDDING_CAPS.maxModelBytes) reasons.push(`Model asset ${(asset / 1e6).toFixed(1)} MB exceeds the ${EMBEDDING_CAPS.maxModelBytes / 1e6} MB cap.`);
  else if (asset < EMBEDDING_CAPS.minModelBytes) reasons.push(`Model asset ${asset} B is below the sanity floor — not a real int8 MiniLM.`);
  if (!env.runtimeAvailable) reasons.push('No ONNX/TFLite runtime linked (needs a custom dev build; Expo Go cannot host it).');
  const rows = Math.max(0, Math.floor(env.vectorRows ?? 0));
  if (rows === 0) reasons.push('No precomputed catalogue vectors bundled (on-device embedding of ~10⁵ docs is never attempted).');
  else if (rows > EMBEDDING_CAPS.maxVectors) reasons.push(`${rows.toLocaleString()} vector rows exceed the ${EMBEDDING_CAPS.maxVectors.toLocaleString()} cap.`);
  const ramMb = (asset ?? 0) / 1e6 + vectorStorageBytes(rows) / 1e6;
  const budget = env.ramBudgetMb ?? EMBEDDING_CAPS.ramBudgetMb;
  if (ramMb > budget) reasons.push(`Model + vectors ≈${ramMb.toFixed(1)} MB exceeds the ${budget} MB RAM budget.`);
  const ok = !env.killSwitch
    && asset != null && asset >= EMBEDDING_CAPS.minModelBytes && asset <= EMBEDDING_CAPS.maxModelBytes
    && !!env.runtimeAvailable && rows > 0 && rows <= EMBEDDING_CAPS.maxVectors && ramMb <= budget;
  if (ok) reasons.push('All guards pass: int8 model + runtime + bounded precomputed vectors.');
  return { mode: ok ? 'embeddings' : 'fallback', reasons };
}

/** Honest UI label for the active mode (never claims embeddings when off). */
export function searchModeLabel(verdict: SearchModeVerdict): string {
  return verdict.mode === 'embeddings'
    ? 'AI embeddings (offline, MiniLM int8) + exact codes first'
    : 'Offline smart search — exact codes first, then synonyms/fuzzy/symptom hints. Embeddings model not bundled.';
}

// ── Embedder contract (the future ONNX adapter implements this) ─────────────

export interface Embedder {
  readonly name: string;
  readonly dim: number;
  embed(text: string): Promise<Float32Array | null>;
}

/**
 * TEST-ONLY deterministic stand-in (token-hash embedding). Clearly labelled:
 * proves the guard/index/fusion plumbing in fixtures; it is NOT a semantic
 * model and must never ship as the production embedder.
 */
export function createMockEmbedderForTests(dim = EMBEDDING_MODEL.dim): Embedder {
  return {
    name: 'mock-hash-embedder (TEST ONLY — not semantic)',
    dim,
    async embed(text: string): Promise<Float32Array | null> {
      const vec = new Float32Array(dim);
      const toks = (text || '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
      for (const tok of toks) {
        let h = 2166136261;
        for (let i = 0; i < tok.length; i++) { h ^= tok.charCodeAt(i); h = Math.imul(h, 16777619); }
        for (let k = 0; k < 4; k++) vec[(h >>> (k * 8)) % dim] += (k % 2 === 0 ? 1 : -1);
      }
      const norm = Math.sqrt(vec.reduce((a, v) => a + v * v, 0));
      if (!norm) return vec;
      for (let i = 0; i < dim; i++) vec[i] /= norm;
      return vec;
    },
  };
}

/** Race a promise against the query budget; timeout resolves null (fallback). */
export async function withEmbeddingTimeout<T>(p: Promise<T>, ms = EMBEDDING_CAPS.queryTimeoutMs): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((res) => { timer = setTimeout(() => res(null), ms); });
  try {
    return await Promise.race([p, timeout]);
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

// ── Vector index (bounded, versioned) ───────────────────────────────────────

export interface VectorIndex {
  /** Catalogue/inventory snapshot stamp this index was built for. */
  version: string;
  dim: number;
  keys: string[];
  /** int8-quantized rows, one per key (dim bytes each). */
  rows: Int8Array[];
}

/** Deterministic per-vector scale quantize to int8 [-127, 127]. */
export function quantizeToInt8(vec: Float32Array): Int8Array {
  let max = 0;
  for (const v of vec) max = Math.max(max, Math.abs(v));
  const out = new Int8Array(vec.length);
  if (!max) return out;
  const scale = 127 / max;
  for (let i = 0; i < vec.length; i++) out[i] = Math.max(-127, Math.min(127, Math.round(vec[i] * scale)));
  return out;
}

/** Cosine similarity between two int8 rows (de-quantized on the fly). */
export function cosineInt8(a: Int8Array, b: Int8Array): number {
  const n = Math.min(a.length, b.length);
  if (!n) return 0;
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < n; i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  if (!na || !nb) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

/** Lazy-index bound: at most `cap` docs, taken deterministically in order. */
export function planLazyIndex<T>(docs: T[], cap: number = EMBEDDING_CAPS.maxLazyIndex): T[] {
  if (!Array.isArray(docs)) return [];
  const c = Math.max(0, Math.floor(cap));
  return c >= docs.length ? docs.slice() : docs.slice(0, c);
}

/**
 * Build a bounded, versioned vector index. The version stamp is the
 * invalidation key: a catalogue swap produces a different stamp and the old
 * index is discarded (rebuild or re-bundle), never silently reused.
 */
export async function buildVectorIndex(
  docs: Array<{ key: string; text: string }>,
  embedder: Embedder,
  opts: { version: string; cap?: number },
): Promise<VectorIndex> {
  const planned = planLazyIndex(docs, opts.cap ?? EMBEDDING_CAPS.maxLazyIndex);
  const keys: string[] = [];
  const rows: Int8Array[] = [];
  for (const d of planned) {
    const vec = await embedder.embed(d.text).catch(() => null);
    if (!vec) continue;
    keys.push(d.key);
    rows.push(quantizeToInt8(vec));
  }
  return { version: opts.version, dim: embedder.dim, keys, rows };
}

/** Top-k keys by cosine similarity to the query vector (descending). */
export function rankByVector(queryVec: Float32Array, index: VectorIndex, topK = 20): Array<{ key: string; score: number }> {
  const q = quantizeToInt8(queryVec);
  const scored = index.keys.map((key, i) => ({ key, score: cosineInt8(q, index.rows[i]) }));
  scored.sort((x, y) => y.score - x.score);
  return scored.slice(0, Math.max(0, Math.floor(topK)));
}

// ── Hybrid fusion (exact codes can never be displaced) ──────────────────────

/**
 * Fuse rankings so exact part-number matches ALWAYS lead, even when the
 * vector ranking loves something else. `exactKeys` (in exact-rank order)
 * come first; vector results follow in their own order, de-duplicated.
 */
export function fuseHybridRanking(exactKeys: string[], vectorKeys: string[], limit = 100): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const k of [...exactKeys, ...vectorKeys]) {
    if (!k || seen.has(k)) continue;
    seen.add(k);
    out.push(k);
    if (out.length >= Math.max(0, Math.floor(limit))) break;
  }
  return out;
}

// ── v1.2.1+ asset contract (real MiniLM, verified artifact) ─────────────────
// The int8 ONNX model is NOT in the source ZIP (23 MB binary). The owner
// fetches it with tools/fetch-minilm-model.cjs, which pins the exact HF
// commit below and verifies size + SHA-256 before writing
// assets/embeddings/model.onnx. The small text assets (vocab/config) ship in
// the repo; their checksums are pinned here too. See EMBEDDINGS.md.

export const EMBEDDING_ASSETS = {
  hfCommit: '1110a243fdf4706b3f48f1d95db1a4f5529b4d41',
  hfBaseUrl: 'https://huggingface.co/sentence-transformers/all-MiniLM-L6-v2/resolve/1110a243fdf4706b3f48f1d95db1a4f5529b4d41',
  modelFile: 'model.onnx',
  modelBytes: 23_026_053,
  modelSha256: '4278337fd0ff3c68bfb6291042cad8ab363e1d9fbc43dcb499fe91c871902474',
  /** FNV-1a of the model file — the fast on-device integrity check
   *  (SHA-256 above is verified at fetch time; pure-TS SHA-256 over 23 MB
   *  would stall the JS thread). */
  modelFnv1a: 'f68f426b',
  vocabFile: 'vocab.txt',
  vocabBytes: 231_508,
  vocabSha256: '07eced375cec144d27c900241f3e339478dec958f92fddbc551f295c992038a3',
  vocabFnv1a: '51f53068',
  configFile: 'config.json',
  configSha256: '953f9c0d463486b10a6871cc2fd59f223b2c70184f49815e7efbcab5d8908b41',
  tokenizerConfigFile: 'tokenizer_config.json',
  tokenizerConfigSha256: 'acb92769e8195aabd29b7b2137a9e6d6e25c476a4f15aa4355c233426c61576b',
  sidecarFile: 'vectors.bin',
  sidecarManifestFile: 'sidecar-manifest.json',
  licence: 'Apache-2.0',
} as const;

/** Extended env for the full resolver: asset/sidecar facts from the probe. */
export interface EmbeddingEnvFull extends EmbeddingEnv {
  /** True when the bundled model file matches the pinned SHA-256. */
  modelSha256Ok?: boolean;
  /** Sidecar manifest row count (0/absent = no sidecar). */
  sidecarRows?: number;
  /** Sidecar manifest stamp matches the current catalogue. */
  sidecarStampOk?: boolean;
  /** Sidecar file checksum verified at load. */
  sidecarChecksumOk?: boolean;
}

/**
 * Full mode decision: the v123 guards PLUS asset checksum and sidecar
 * stamp/checksum. Embeddings win only when every check passes; any failure
 * keeps Search v2 with the specific reason surfaced to the UI.
 */
export function resolveSearchModeFull(env: EmbeddingEnvFull): SearchModeVerdict {
  const base = resolveSearchMode(env);
  if (base.mode === 'fallback') return base;
  const reasons = [...base.reasons];
  if (env.modelSha256Ok === false) {
    reasons.push('Bundled model file failed its SHA-256 check — re-fetch it (tools/fetch-minilm-model.cjs).');
    return { mode: 'fallback', reasons };
  }
  const sidecarRows = Math.max(0, Math.floor(env.sidecarRows ?? 0));
  if (sidecarRows <= 0) {
    reasons.push('No vector sidecar manifest found (generate with tools/generate-vectors.py).');
    return { mode: 'fallback', reasons };
  }
  if (env.sidecarStampOk === false) {
    reasons.push('Vector sidecar is stale for the current catalogue — regenerate it.');
    return { mode: 'fallback', reasons };
  }
  if (env.sidecarChecksumOk === false) {
    reasons.push('Vector sidecar failed its checksum — regenerate it.');
    return { mode: 'fallback', reasons };
  }
  return { mode: 'embeddings', reasons };
}

/** Honest UI label with the specific fallback reason (never over-claims). */
export function searchModeLabelFull(verdict: SearchModeVerdict): string {
  if (verdict.mode === 'embeddings') return searchModeLabel(verdict);
  const reason = (verdict.reasons.find((r) => !r.startsWith('All guards pass')) || 'Embeddings model not bundled.').replace(/\.$/, '');
  return `Offline smart search — exact codes first, then synonyms/fuzzy/symptom hints. ${reason}.`;
}
