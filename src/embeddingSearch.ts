// ── Embedding search runtime glue (Feature 6, v1.2.1+) ──────────────────────
// Wires the guarded adapter (embeddings.ts), the real ONNX embedder
// (minilm.ts) and the precomputed vector sidecar (vectorSidecar.ts) into
// Search v2 without ever endangering it.
//
// Guarantees:
//   * v1.2.5: OFF BY DEFAULT and OPT-IN ONLY. `setEmbeddingsOptIn(true)` (the
//     Search screen toggle, persisted) is the only thing that may start the
//     provider. Opening or scrolling Search never loads a model, downloads an
//     asset, computes vectors or scans the catalogue for a stamp.
//   * NOTHING runs at import/startup. Loading is lazy (first opted-in query)
//     and only once per app session.
//   * Every guard is checked BEFORE any model bytes are read: kill switch,
//     native runtime present, model size/FNV, sidecar manifest (dim/rows/
//     stamp), and the RAM budget (vectors + session + cache).
//   * Any failure returns null → the caller keeps the v123 Search v2 ranking,
//     and `embeddingStatusLabel()` says exactly why, honestly.
//   * The rerank it returns can only reorder within Search v2 buckets
//     (see rerankWithEmbeddings) — never promote a wrong part type, never
//     displace an exact code.

import {
  EMBEDDING_ASSETS, EMBEDDING_CAPS, EMBEDDING_MODEL, defaultEmbeddingEnv,
  resolveSearchModeFull, searchModeLabelFull, withEmbeddingTimeout,
  type EmbeddingEnvFull, type SearchModeVerdict,
} from './embeddings';
import { OnnxEmbedder, isOnnxRuntimeAvailable, loadVocabFromText, WordPieceTokenizer, QUERY_CACHE_CAP } from './minilm';
import {
  checkFootprint, estimateFootprint, fnv1a32, loadSidecarVectors, rerankWithEmbeddings,
  validateSidecarManifest, type VectorSidecarManifest,
} from './vectorSidecar';
import type { ScoredPart } from './semantic';
import { getCatalogueStamp } from './catalogue';
import { shouldUseEmbeddings } from './searchWindow';

// ── Pure planning (tested without expo/native) ──────────────────────────────

export interface LoadPlanInput {
  killSwitch: boolean;
  runtimeAvailable: boolean;
  modelBytes: number;
  vocabBytes: number;
  sidecarManifest: VectorSidecarManifest | null | undefined;
  catalogueStamp: string;
  ramBudgetMb: number;
}

export interface LoadPlan {
  action: 'load' | 'fallback';
  reason: string;
  mode: SearchModeVerdict;
}

/**
 * Decide whether to load the model — pure, so the guard boundaries are tested
 * directly. Order matters: the cheap/global switches (kill switch, runtime
 * presence) win first, then asset contract, then manifest/stamp, then RAM.
 */
export function planEmbeddingLoad(input: LoadPlanInput): LoadPlan {
  const env: EmbeddingEnvFull = {
    ...defaultEmbeddingEnv(),
    killSwitch: input.killSwitch,
    runtimeAvailable: input.runtimeAvailable,
    modelAssetBytes: input.modelBytes,
    vectorRows: Math.max(0, Math.floor(input.sidecarManifest?.rows ?? 0)),
    ramBudgetMb: input.ramBudgetMb,
    modelSha256Ok: true, // real integrity is the FNV check below (SHA-256 at fetch time)
    sidecarRows: Math.max(0, Math.floor(input.sidecarManifest?.rows ?? 0)),
    sidecarStampOk: input.sidecarManifest ? input.sidecarManifest.catalogueStamp === input.catalogueStamp : false,
    sidecarChecksumOk: true, // verified on load in loadSidecarVectors
  };
  const mode = resolveSearchModeFull(env);
  if (mode.mode === 'fallback') return { action: 'fallback', reason: searchModeLabelFull(mode), mode };

  const manifest = validateSidecarManifest(input.sidecarManifest, { catalogueStamp: input.catalogueStamp });
  if (!manifest.ok) return { action: 'fallback', reason: manifest.reason, mode: { mode: 'fallback', reasons: [manifest.reason] } };

  const fp = estimateFootprint({
    modelBytes: input.modelBytes,
    rows: input.sidecarManifest?.rows ?? 0,
    cacheEntries: QUERY_CACHE_CAP,
    dim: EMBEDDING_MODEL.dim,
  });
  const ram = checkFootprint(fp, input.ramBudgetMb);
  if (!ram.ok) return { action: 'fallback', reason: ram.reason, mode: { mode: 'fallback', reasons: [ram.reason] } };

  return { action: 'load', reason: searchModeLabelFull({ mode: 'embeddings', reasons: [] }), mode: { mode: 'embeddings', reasons: [] } };
}

/** True when the bundle really carries a plausible model file (placeholder
 *  assets are a few bytes, the real int8 model is 23,026,053 B). */
export function modelBytesPlausible(bytes: number): boolean {
  return bytes >= EMBEDDING_CAPS.minModelBytes && bytes <= EMBEDDING_CAPS.maxModelBytes;
}

// ── Runtime state ───────────────────────────────────────────────────────────

interface Provider {
  embedder: OnnxEmbedder;
  rowFor: (id: string) => Int8Array | undefined;
  rows: number;
}

let providerPromise: Promise<Provider | null> | null = null;
let provider: Provider | null = null;
let lastReason = 'AI re-rank is off (default) — plain SQL search in use';
let lastMode: SearchModeVerdict = { mode: 'fallback', reasons: [lastReason] };

/**
 * User opt-in (persisted as the `search_embeddings` setting). Default OFF.
 * While off, `semanticRerankerFor()` returns undefined immediately — no asset
 * download, no catalogue stamp scan, no ONNX session, no vector maths.
 */
let optIn = false;
export function setEmbeddingsOptIn(enabled: boolean): void {
  const next = enabled === true;
  if (next === optIn) return;
  optIn = next;
  if (!next) {
    // Turning AI re-rank off releases the native session and lets the next
    // opted-in query reload lazily.
    void disposeEmbeddings();
  }
}
export function embeddingsOptInEnabled(): boolean {
  return optIn;
}

/** Honest, specific status for the Catalogue UI. */
export function embeddingStatusLabel(): string {
  if (!optIn) return 'AI re-rank: off (default) — plain SQL search';
  return provider ? searchModeLabelFull({ mode: 'embeddings', reasons: [] }) : searchModeLabelFull(lastMode.mode === 'embeddings'
    ? { mode: 'fallback', reasons: [lastReason] }
    : lastMode);
}

export function embeddingsActive(): boolean {
  return provider != null;
}

/** Test hook: drop all runtime state (no native calls). */
export function __resetEmbeddingRuntimeForTests(): void {
  providerPromise = null;
  provider = null;
  lastReason = 'Embeddings model not bundled.';
  lastMode = { mode: 'fallback', reasons: [lastReason] };
}

function killSwitchOn(): boolean {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { default: Constants } = require('expo-constants');
    const extra = Constants?.expoConfig?.extra ?? Constants?.manifest2?.extra ?? {};
    return extra?.embeddingsKillSwitch === true;
  } catch {
    return false;
  }
}

async function fnvFileHex(uri: string, size: number): Promise<string | null> {
  try {
    const FS = await import('expo-file-system');
    const file = new FS.File(uri);
    const handle = file.open(FS.FileMode.ReadOnly);
    let h = 0x811c9dc5;
    const chunk = 4 * 1024 * 1024;
    let off = 0;
    while (off < size) {
      handle.offset = off;
      const len = Math.min(chunk, size - off);
      const bytes = await handle.readBytes(len);
      if (!bytes || bytes.length !== len) { handle.close(); return null; }
      h = fnv1a32(bytes, h);
      off += len;
    }
    handle.close();
    return (h >>> 0).toString(16).padStart(8, '0');
  } catch {
    return null;
  }
}

async function buildProvider(): Promise<Provider | null> {
  try {
    if (killSwitchOn()) {
      lastReason = 'Embeddings are switched off by the kill-switch (app.json extra.embeddingsKillSwitch).';
      lastMode = { mode: 'fallback', reasons: [lastReason] };
      return null;
    }
    const runtimeAvailable = isOnnxRuntimeAvailable();
    const { Asset } = await import('expo-asset');
    const moduleId = (m: unknown): number => {
      const v = m as { default?: unknown } | number;
      return typeof v === 'number' ? v : (((v as { default?: unknown })?.default ?? 0) as number);
    };
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const modelAsset = Asset.fromModule(moduleId(require('../assets/embeddings/model.onnx')));
    await modelAsset.downloadAsync().catch(() => undefined);
    const modelUri = modelAsset.localUri || modelAsset.uri || '';
    let modelBytes = 0;
    if (modelUri) {
      try {
        const FS = await import('expo-file-system');
        const f = new FS.File(modelUri);
        modelBytes = f.size ?? 0;
      } catch { modelBytes = 0; }
    }
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const manifestRaw = require('../assets/embeddings/sidecar-manifest.json') as unknown;
    const sidecarManifest = (manifestRaw && typeof manifestRaw === 'object'
      ? ((manifestRaw as { default?: unknown }).default ?? manifestRaw)
      : null) as VectorSidecarManifest | null;

    // Opt-in path only: collect ids here (chunked) because the sidecar rows
    // are addressed by catalogue position. Never called while AI re-rank is off.
    const stampRes = await getCatalogueStamp({ includeIds: true });
    const plan = planEmbeddingLoad({
      killSwitch: false,
      runtimeAvailable,
      modelBytes,
      vocabBytes: 0,
      sidecarManifest,
      catalogueStamp: stampRes.stamp,
      ramBudgetMb: EMBEDDING_CAPS.ramBudgetMb,
    });
    if (plan.action === 'fallback') {
      lastReason = plan.reason.replace(/\.$/, '') + '.';
      lastMode = plan.mode;
      return null;
    }
    if (!modelBytesPlausible(modelBytes)) {
      lastReason = `Bundled model is ${modelBytes} B — outside the ${(EMBEDDING_CAPS.minModelBytes / 1e6)}–${(EMBEDDING_CAPS.maxModelBytes / 1e6)} MB contract. Refusing it.`;
      lastMode = { mode: 'fallback', reasons: [lastReason] };
      return null;
    }
    const modelHash = await fnvFileHex(modelUri, modelBytes);
    if (modelHash !== EMBEDDING_ASSETS.modelFnv1a) {
      lastReason = 'Bundled model failed its checksum — re-fetch it with tools/fetch-minilm-model.cjs.';
      lastMode = { mode: 'fallback', reasons: [lastReason] };
      return null;
    }

    // Vocab (small text asset; bundled with the source).
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const vocabAsset = Asset.fromModule(moduleId(require('../assets/embeddings/vocab.txt')));
    await vocabAsset.downloadAsync().catch(() => undefined);
    const vocabUri = vocabAsset.localUri || vocabAsset.uri || '';
    if (!vocabUri) return null;
    const FS2 = await import('expo-file-system');
    const vocabText = await new FS2.File(vocabUri).text();
    const vocab = loadVocabFromText(vocabText);
    if (vocab.size < 1000) {
      lastReason = 'Tokenizer vocab is missing or truncated — falling back to Search v2.';
      lastMode = { mode: 'fallback', reasons: [lastReason] };
      return null;
    }
    const tokenizer = new WordPieceTokenizer(vocab);

    // Sidecar vectors (chunked read + FNV verification against the manifest).
    const sidecarUri = await (async () => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const a = Asset.fromModule(moduleId(require('../assets/embeddings/vectors.bin')));
      await a.downloadAsync().catch(() => undefined);
      return a.localUri || a.uri || '';
    })();
    if (!sidecarUri) return null;
    const loaded = await loadSidecarVectors({
      manifest: sidecarManifest,
      catalogueStamp: stampRes.stamp,
      readChunk: async (offset, length) => {
        const f = new FS2.File(sidecarUri);
        const handle = f.open(FS2.FileMode.ReadOnly);
        try {
          handle.offset = offset;
          return await handle.readBytes(length);
        } finally {
          handle.close();
        }
      },
    });
    if (!loaded.ok || !loaded.rows) {
      lastReason = loaded.reason;
      lastMode = { mode: 'fallback', reasons: [loaded.reason] };
      return null;
    }

    const embedder = new OnnxEmbedder({ modelPath: modelUri, tokenizer, cacheCap: QUERY_CACHE_CAP });
    const ids = stampRes.ids;
    const rows = loaded.rows;
    // O(1) id → vector row lookup (built once at load).
    const indexById = new Map<string, number>();
    ids.forEach((id, i) => indexById.set(id, i));
    const rowForFast = (id: string): Int8Array | undefined => {
      const i = indexById.get(id);
      return i === undefined ? undefined : rows[i];
    };
    provider = { embedder, rowFor: rowForFast, rows: rows.length };
    lastReason = '';
    lastMode = { mode: 'embeddings', reasons: [] };
    return provider;
  } catch {
    lastReason = 'Embeddings could not start on this device — staying on Search v2.';
    lastMode = { mode: 'fallback', reasons: [lastReason] };
    return null;
  }
}

function ensureProvider(): Promise<Provider | null> {
  if (!providerPromise) providerPromise = buildProvider().catch(() => null);
  return providerPromise;
}

/**
 * Reranker for one query, or undefined when embeddings are not available.
 * Embeddings only ever reorder an already-prefiltered Search v2 ranking.
 */
export async function semanticRerankerFor(
  query: string,
  opts: { timeoutMs?: number } = {},
): Promise<((ranked: ScoredPart[]) => ScoredPart[]) | undefined> {
  const text = (query || '').trim();
  if (text.length < 2) return undefined;
  // Gate #0 (v1.2.5): opt-in only. Everything below — asset download, model
  // FNV, tokenizer, sidecar vectors, ONNX session, catalogue stamp — is
  // skipped while the user has not explicitly enabled AI re-rank.
  const gate = shouldUseEmbeddings({ optIn, killSwitch: defaultEmbeddingEnv().killSwitch === true });
  if (!gate.enabled) {
    lastReason = gate.reason;
    lastMode = { mode: 'fallback', reasons: [gate.reason] };
    return undefined;
  }
  const p = await ensureProvider();
  if (!p) return undefined;
  const vec = await withEmbeddingTimeout(p.embedder.embed(text)).catch(() => null);
  if (!vec) return undefined;
  void opts;
  return (ranked: ScoredPart[]) => rerankWithEmbeddings(ranked, vec, p.rowFor, { queryText: text });
}

/** Release the native session (e.g. low-memory warning). Lazy again after. */
export async function disposeEmbeddings(): Promise<void> {
  const p = provider;
  provider = null;
  providerPromise = null;
  if (p) await p.embedder.dispose().catch(() => undefined);
}
