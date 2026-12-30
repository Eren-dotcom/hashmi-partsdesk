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
//
// v1.3.0 — CRASH FIX (ONNX removed from the app): the shipped build NO LONGER
// loads a model anywhere. `onnxruntime-react-native` is never required, the
// bundled `model.onnx` asset is never read, no session is created, and
// `semanticRerankerFor()` always returns undefined. Search, catalogue open,
// scroll and Home search therefore run on SQL + Search v2 ranking only.
// The pure planning helpers below are kept (and tested) as the guard contract
// a future build would have to satisfy; `AI_RERANK_REMOVED` is the hard switch
// the test suite asserts on.

import {
  EMBEDDING_ASSETS, EMBEDDING_CAPS, EMBEDDING_MODEL, defaultEmbeddingEnv,
  resolveSearchModeFull, searchModeLabelFull, withEmbeddingTimeout,
  type EmbeddingEnvFull, type SearchModeVerdict,
} from './embeddings';
import { QUERY_CACHE_CAP } from './minilm';
import {
  checkFootprint, estimateFootprint, fnv1a32, loadSidecarVectors, rerankWithEmbeddings,
  validateSidecarManifest, type VectorSidecarManifest,
} from './vectorSidecar';
import type { ScoredPart } from './semantic';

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

// ── v1.3.0: the native path is GONE ─────────────────────────────────────────
// A phone force-closed on search with AI re-rank ON (v1.2.9). Root cause class:
// loading a 23 MB ONNX model + building a session on the JS thread while a
// search page is being assembled. The fix is not a better guard — it is that
// the app no longer ships a model load at all.
//
// What that means concretely:
//   * no `require('onnxruntime-react-native')` anywhere in the app bundle;
//   * no `require('../assets/embeddings/model.onnx')`, no Asset.downloadAsync
//     of a model, no `InferenceSession.create`;
//   * `semanticRerankerFor()` returns undefined immediately (typed as the same
//     contract the screen used), so `rerank` is always undefined downstream and
//     `searchCatalogueSemantic` always uses plain SQL ranking;
//   * the UI no longer offers an "AI re-rank: ON" toggle (nothing to turn on).
export const AI_RERANK_REMOVED = true;

/** Stable, short label for the UI (no jargon). */
export const SEARCH_MODE_LABEL = 'SQL search';

let lastReason = 'AI re-rank has been removed in this build — SQL search only.';

/**
 * User opt-in setting is kept only so old installs that still store
 * `search_embeddings=1` do not break, and so Settings can show a plain note.
 * It can never start a model load.
 */
let optIn = false;
export function setEmbeddingsOptIn(enabled: boolean): void {
  optIn = enabled === true;
}
export function embeddingsOptInEnabled(): boolean {
  return optIn;
}

/** Always false: no provider can exist in this build. */
export function embeddingsActive(): boolean {
  return false;
}

/** Short, honest status for the Catalogue header. */
export function embeddingStatusLabel(): string {
  return SEARCH_MODE_LABEL;
}

/** Reason string, for tests/diagnostics (never rendered as a long lecture). */
export function embeddingStatusReason(): string {
  return lastReason;
}

/** Test hook: kept for API compatibility; there is no runtime state to reset. */
export function __resetEmbeddingRuntimeForTests(): void {
  optIn = false;
  lastReason = 'AI re-rank has been removed in this build — SQL search only.';
}

/**
 * Reranker for one query. ALWAYS undefined in v1.3.0 — the signature is kept so
 * callers (and tests) treat "no reranker" as the normal path.
 */
export async function semanticRerankerFor(
  _query: string,
  _opts: { timeoutMs?: number } = {},
): Promise<((ranked: ScoredPart[]) => ScoredPart[]) | undefined> {
  return undefined;
}

/** Nothing to release — no native session is ever created. */
export async function disposeEmbeddings(): Promise<void> {
  lastReason = 'AI re-rank has been removed in this build — SQL search only.';
}
