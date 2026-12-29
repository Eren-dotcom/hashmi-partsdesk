// ── Real MiniLM inference (Feature 6, v1.2.1+) ──────────────────────────────
// WordPiece tokenization + mean pooling + L2 normalization driving the int8
// all-MiniLM-L6-v2 ONNX model through onnxruntime-react-native.
//
// HARD RULES (same as the ML Kit probe in mlkit.ts):
//   * NO top-level native import. The ONNX module is require()'d lazily inside
//     a try/catch, so Expo Go / builds without the native library keep working
//     on the Search v2 fallback (semantic.ts) with zero behaviour change.
//   * The session is created lazily on first embed() and shared. Nothing here
//     runs at app startup.
//   * Every failure returns null — callers fall back to Search v2. This module
//     never throws into the search path.
//
// Model contract (verified against the real artifact, see EMBEDDINGS.md):
//   inputs  input_ids / attention_mask / token_type_ids  int64 [batch, seq]
//   output  last_hidden_state                            float [batch, seq, 384]
//   vocab   BERT WordPiece, 30,522 tokens, uncased (lowercase + accent strip)

import { Embedder, EMBEDDING_MODEL, withEmbeddingTimeout } from './embeddings';

/** Token cap per encode. The model supports 512 positions; 256 is plenty for
 *  part names/queries and keeps on-device latency bounded. */
export const MINILM_MAX_LEN = 256;
/** Query-embedding LRU entries (each entry is one 384-float vector). */
export const QUERY_CACHE_CAP = 256;

const CLS = '[CLS]';
const SEP = '[SEP]';
const UNK = '[UNK]';
const MAX_WORD_CHARS = 100;

// ── WordPiece tokenizer (vocab-driven, BERT rules) ───────────────────────────

export class WordPieceTokenizer {
  private readonly vocab: Map<string, number>;
  private readonly clsId: number;
  private readonly sepId: number;
  private readonly unkId: number;
  readonly maxLen: number;

  constructor(vocab: Map<string, number>, maxLen = MINILM_MAX_LEN) {
    this.vocab = vocab;
    this.clsId = vocab.get(CLS) ?? 101;
    this.sepId = vocab.get(SEP) ?? 102;
    this.unkId = vocab.get(UNK) ?? 100;
    this.maxLen = Math.max(2, Math.floor(maxLen));
  }

  /** BERT basic tokenization: lowercase, strip accents, split whitespace and
   *  punctuation. Non-Latin scripts (e.g. Devanagari) survive as whole words
   *  and then mostly map to [UNK] — the model is English-uncased, and the
   *  rerank layer refuses non-Latin queries outright (see vectorSidecar.ts). */
  basicTokenize(text: string): string[] {
    const lowered = (text || '').toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');
    const out: string[] = [];
    for (const raw of lowered.split(/\s+/)) {
      if (!raw) continue;
      let cur = '';
      for (const ch of raw) {
        if (/\p{P}/u.test(ch)) {
          if (cur) { out.push(cur); cur = ''; }
          out.push(ch);
        } else if (/\p{C}/u.test(ch)) {
          if (cur) { out.push(cur); cur = ''; }
        } else {
          cur += ch;
        }
      }
      if (cur) out.push(cur);
    }
    return out;
  }

  /** Greedy longest-match-first WordPiece for one basic token. */
  wordpiece(token: string): string[] {
    if (token.length > MAX_WORD_CHARS) return [UNK];
    const pieces: string[] = [];
    let start = 0;
    while (start < token.length) {
      let end = token.length;
      let found: string | null = null;
      while (start < end) {
        const sub = (start === 0 ? '' : '##') + token.slice(start, end);
        if (this.vocab.has(sub)) { found = sub; break; }
        end--;
      }
      if (found == null) return [UNK];
      pieces.push(found);
      start = end;
    }
    return pieces;
  }

  /** Full encode: [CLS] pieces [SEP], truncated to maxLen (SEP preserved). */
  encode(text: string): number[] {
    const pieces: string[] = [];
    for (const tok of this.basicTokenize(text)) pieces.push(...this.wordpiece(tok));
    const budget = this.maxLen - 2;
    const ids = [this.clsId, ...pieces.slice(0, budget).map((p) => this.vocab.get(p) ?? this.unkId), this.sepId];
    return ids;
  }
}

/** Parse a BERT vocab.txt (one token per line, id = line index). */
export function loadVocabFromText(text: string): Map<string, number> {
  const vocab = new Map<string, number>();
  const lines = (text || '').split('\n');
  for (let i = 0; i < lines.length; i++) {
    const tok = lines[i].replace(/\r$/, '');
    if (tok && !vocab.has(tok)) vocab.set(tok, i);
  }
  return vocab;
}

// ── Pooling / normalization maths ────────────────────────────────────────────

/** Mean pooling over token positions where mask = 1. */
export function meanPool(hidden: Float32Array, seqLen: number, dim: number, mask: number[]): Float32Array {
  const out = new Float32Array(dim);
  let count = 0;
  for (let t = 0; t < seqLen; t++) {
    if (!mask[t]) continue;
    count++;
    const base = t * dim;
    for (let d = 0; d < dim; d++) out[d] += hidden[base + d];
  }
  if (count > 0) for (let d = 0; d < dim; d++) out[d] /= count;
  return out;
}

/** L2-normalize (zero vector stays zero). */
export function l2Normalize(vec: Float32Array): Float32Array {
  let sum = 0;
  for (const v of vec) sum += v * v;
  const norm = Math.sqrt(sum);
  const out = new Float32Array(vec.length);
  if (!norm) return out;
  for (let i = 0; i < vec.length; i++) out[i] = vec[i] / norm;
  return out;
}

// ── ONNX session plumbing (injected for tests, lazy for production) ──────────

export interface OnnxTensorLike {
  data: Float32Array;
  dims: number[];
}

export interface OnnxSessionLike {
  run(feeds: Record<string, unknown>): Promise<Record<string, OnnxTensorLike>>;
  endSession?: () => Promise<void> | void;
}

export interface OrtModuleLike {
  InferenceSession: { create(modelPath: string): Promise<OnnxSessionLike> };
  Tensor: new (type: string, data: unknown, dims: number[]) => unknown;
}

let cachedOrt: OrtModuleLike | null = null;
let probedOrt = false;

/** Lazy require of the native ONNX module (Expo Go safe — never throws). */
export function loadOrtModule(): OrtModuleLike | null {
  if (!probedOrt) {
    probedOrt = true;
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const m = require('onnxruntime-react-native');
      const InferenceSession = m?.InferenceSession ?? m?.default?.InferenceSession;
      const Tensor = m?.Tensor ?? m?.default?.Tensor;
      cachedOrt = InferenceSession && Tensor ? { InferenceSession, Tensor } : null;
    } catch {
      cachedOrt = null;
    }
  }
  return cachedOrt;
}

/** True only when the ONNX native module is actually linked in this build. */
export function isOnnxRuntimeAvailable(): boolean {
  return loadOrtModule() != null;
}

// ── The real embedder ────────────────────────────────────────────────────────

export interface OnnxEmbedderOptions {
  modelPath: string;
  tokenizer: WordPieceTokenizer;
  /** Injected for tests (fake session). Defaults to the lazy native module. */
  ort?: OrtModuleLike | null;
  cacheCap?: number;
  dim?: number;
}

export class OnnxEmbedder implements Embedder {
  readonly name = `onnx-minilm (${EMBEDDING_MODEL.id}, int8)`;
  readonly dim: number;
  private readonly modelPath: string;
  private readonly tokenizer: WordPieceTokenizer;
  private readonly ortOverride: OrtModuleLike | null | undefined;
  private readonly cacheCap: number;
  private sessionPromise: Promise<OnnxSessionLike | null> | null = null;
  private readonly cache = new Map<string, Float32Array>();

  constructor(opts: OnnxEmbedderOptions) {
    this.modelPath = opts.modelPath;
    this.tokenizer = opts.tokenizer;
    this.ortOverride = opts.ort;
    this.cacheCap = Math.max(1, Math.floor(opts.cacheCap ?? QUERY_CACHE_CAP));
    this.dim = opts.dim ?? EMBEDDING_MODEL.dim;
  }

  private ort(): OrtModuleLike | null {
    return this.ortOverride !== undefined ? this.ortOverride : loadOrtModule();
  }

  /** Single shared session, created on first use. Creation failure is cached
   *  (returns null forever after) so a broken asset fails fast to fallback
   *  instead of retrying native errors on every query. */
  private getSession(): Promise<OnnxSessionLike | null> {
    if (!this.sessionPromise) {
      this.sessionPromise = (async () => {
        try {
          const ort = this.ort();
          if (!ort) return null;
          return await ort.InferenceSession.create(this.modelPath);
        } catch {
          return null;
        }
      })();
    }
    return this.sessionPromise;
  }

  /** Release the native session. Safe to call when never used. */
  async dispose(): Promise<void> {
    const p = this.sessionPromise;
    this.sessionPromise = null;
    this.cache.clear();
    if (!p) return;
    try {
      const s = await p;
      await s?.endSession?.();
    } catch { /* already gone */ }
  }

  /** Test hook: forget a cached session-creation failure. */
  reset(): void {
    this.sessionPromise = null;
    this.cache.clear();
  }

  async embed(text: string): Promise<Float32Array | null> {
    const key = text || '';
    const hit = this.cache.get(key);
    if (hit) {
      // LRU refresh: re-insert so the oldest entry is evicted first.
      this.cache.delete(key);
      this.cache.set(key, hit);
      return hit;
    }
    const vec = await this.embedUncached(key).catch(() => null);
    if (vec) {
      this.cache.set(key, vec);
      while (this.cache.size > this.cacheCap) {
        const oldest = this.cache.keys().next().value;
        if (oldest === undefined) break;
        this.cache.delete(oldest);
      }
    }
    return vec;
  }

  private async embedUncached(text: string): Promise<Float32Array | null> {
    const ort = this.ort();
    const session = await this.getSession();
    if (!ort || !session) return null;
    const ids = this.tokenizer.encode(text);
    const seqLen = ids.length;
    const mask = new Array<number>(seqLen).fill(1);
    const typeIds = new Array<number>(seqLen).fill(0);
    // int64 feeds: BigInt64Array.from() needs an explicit BigInt mapper
    // (numbers are NOT auto-converted, and the model contract is int64).
    const toInt64 = (arr: number[]) => BigInt64Array.from(arr, (v) => BigInt(v));
    const feeds: Record<string, unknown> = {
      input_ids: new ort.Tensor('int64', toInt64(ids), [1, seqLen]),
      attention_mask: new ort.Tensor('int64', toInt64(mask), [1, seqLen]),
      token_type_ids: new ort.Tensor('int64', toInt64(typeIds), [1, seqLen]),
    };
    const out = await session.run(feeds);
    const hidden = out?.['last_hidden_state'];
    if (!hidden || !hidden.data || hidden.data.length < seqLen * this.dim) return null;
    return l2Normalize(meanPool(hidden.data, seqLen, this.dim, mask));
  }
}

/** Embed with the standard query budget; overruns resolve null (fallback). */
export async function embedWithBudget(embedder: Embedder, text: string): Promise<Float32Array | null> {
  return withEmbeddingTimeout(embedder.embed(text));
}
