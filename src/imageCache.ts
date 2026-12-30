// ── v1.3.1 image cache + retry policy (pure) ────────────────────────────────
// Two separate problems, two separate answers:
//
// 1. CACHE. React Native already keeps decoded images in a native memory cache
//    and an on-disk HTTP cache (Fresco on Android, SDWebImage/NSURLCache on
//    iOS) — both capped by the OS. What was missing on our side was a bound:
//    every screen kept issuing fresh requests for the same URL, so a fast
//    scroll could queue dozens of decodes of one photo. This module keeps a
//    bounded LRU *index* of what we asked for (entries + estimated bytes) and
//    tells the caller when to skip a request it already has. No new native
//    dependency: the actual bytes still live in the platform cache.
//
// 2. RETRY. A single dead supplier URL used to retry forever inside a list,
//    which is the retry storm that makes a phone stutter. Retries are now:
//      • hero/detail photo: up to 2 retries with 400 ms → 1.2 s backoff
//      • list rows / thumbnails: ZERO retries (one attempt, then placeholder)
//      • never more than MAX_INFLIGHT per cache key at a time
//    Everything here is a pure function so the mock suites can pin it.

/** Hard caps — deliberately small; a phone photo is ~100–300 KB decoded. */
export const IMAGE_CACHE_LIMITS = {
  /** Distinct URLs we remember (index only, not the bytes). */
  maxEntries: 64,
  /** Estimated decoded bytes we will keep track of before evicting. */
  maxEstimateBytes: 24 * 1024 * 1024,
  /** Retries for the one hero photo on a detail screen. */
  maxRetriesHero: 2,
  /** Retries inside a list/thumbnail — none, by design. */
  maxRetriesList: 0,
  /** First backoff step; doubles, then clamps at retryMaxMs. */
  retryBaseMs: 400,
  retryMaxMs: 4000,
  /** Prefetch at most this many gallery neighbours ahead. */
  prefetchAhead: 2,
  /** Never warm more than this many URLs for one part. */
  prefetchPerPart: 3,
} as const;

/** Deterministic backoff (attempt 1 → 400 ms, 2 → 800 ms, capped). */
export function retryDelayMs(attempt: number): number {
  const a = Math.max(0, Math.floor(Number(attempt) || 0));
  const raw = IMAGE_CACHE_LIMITS.retryBaseMs * Math.pow(2, a);
  return Math.min(IMAGE_CACHE_LIMITS.retryMaxMs, Math.max(0, raw));
}

/** May this attempt be retried? Lists never retry. */
export function shouldRetry(attempt: number, inList: boolean): boolean {
  const used = Math.max(0, Math.floor(Number(attempt) || 0));
  const max = inList ? IMAGE_CACHE_LIMITS.maxRetriesList : IMAGE_CACHE_LIMITS.maxRetriesHero;
  return used < max;
}

/** Rough decoded size, clamped so one absurd URL cannot blow the budget. */
export function estimateImageBytes(width?: number, height?: number): number {
  const w = Math.max(0, Math.min(4096, Math.floor(Number(width) || 0)));
  const h = Math.max(0, Math.min(4096, Math.floor(Number(height) || 0)));
  if (!w || !h) return 160 * 1024;            // unknown: assume a small thumb
  const bytes = w * h * 4;
  return Math.max(16 * 1024, Math.min(IMAGE_CACHE_LIMITS.maxEstimateBytes, bytes));
}

export interface CacheEntry {
  url: string;
  bytes: number;
  usedAt: number;
  hits: number;
}

export interface CacheSnapshot {
  entries: number;
  bytes: number;
  urls: string[];
}

/**
 * Bounded LRU index of image requests. `touch()` is called when a photo is
 * shown (or prefetched) — the returned snapshot tells the caller whether the
 * budget was exceeded, and what to drop.
 */
export class ImageCacheIndex {
  private map = new Map<string, CacheEntry>();
  private clock = 0;

  constructor(
    private readonly maxEntries = IMAGE_CACHE_LIMITS.maxEntries,
    private readonly maxBytes = IMAGE_CACHE_LIMITS.maxEstimateBytes,
  ) {}

  touch(url: string, bytes = estimateImageBytes()): { evicted: string[]; hit: boolean } {
    const key = String(url || '');
    if (!key) return { evicted: [], hit: false };
    this.clock += 1;
    const existing = this.map.get(key);
    if (existing) {
      existing.usedAt = this.clock;
      existing.hits += 1;
      return { evicted: [], hit: true };
    }
    this.map.set(key, { url: key, bytes: Math.max(0, Math.floor(bytes) || 0), usedAt: this.clock, hits: 0 });
    const evicted: string[] = [];
    const overEntries = () => this.map.size > this.maxEntries;
    const totalBytes = () => [...this.map.values()].reduce((n, e) => n + e.bytes, 0);
    while (overEntries() || totalBytes() > this.maxBytes) {
      let oldest: CacheEntry | null = null;
      for (const e of this.map.values()) {
        if (!oldest || e.usedAt < oldest.usedAt) oldest = e;
      }
      if (!oldest || oldest.url === key) break; // never evict the row we just added
      this.map.delete(oldest.url);
      evicted.push(oldest.url);
      if (this.map.size <= 1) break;
    }
    return { evicted, hit: false };
  }

  has(url: string): boolean { return this.map.has(String(url || '')); }
  get size(): number { return this.map.size; }
  get bytes(): number { return [...this.map.values()].reduce((n, e) => n + e.bytes, 0); }
  snapshot(): CacheSnapshot { return { entries: this.map.size, bytes: this.bytes, urls: [...this.map.keys()] }; }
  reset(): void { this.map.clear(); this.clock = 0; }
}

/** One shared index for the app (screens do not own caches). */
export const imageCache = new ImageCacheIndex();

/**
 * What to warm up for a gallery: the one being shown plus a bounded look-ahead
 * (never the whole album — that is how a phone runs out of memory).
 */
export function prefetchPlan(urls: string[], index: number, ahead = IMAGE_CACHE_LIMITS.prefetchAhead): string[] {
  const list = Array.isArray(urls) ? urls.filter((u) => typeof u === 'string' && u) : [];
  if (!list.length) return [];
  const i = Math.max(0, Math.min(list.length - 1, Math.floor(Number(index) || 0)));
  const out: string[] = [];
  for (let k = i; k <= Math.min(list.length - 1, i + Math.max(0, Math.floor(ahead))); k++) out.push(list[k]);
  return out.slice(0, IMAGE_CACHE_LIMITS.prefetchPerPart);
}

// ── retry gate: one dead URL can never monopolise the frame loop ────────────
export interface RetryGate {
  /** Attempts currently scheduled/active per URL. */
  inflight: Record<string, number>;
  /** Total retries taken in this session (diagnostics + tests). */
  retries: number;
  /** URLs that have exhausted their budget (never retried again). */
  dead: string[];
}

export const emptyRetryGate = (): RetryGate => ({ inflight: {}, retries: 0, dead: [] });

/**
 * Decide whether a failed load may be scheduled again.
 * Blocks: unknown URL, already dead, a retry already queued for it, or a list.
 */
export function scheduleRetry(
  gate: RetryGate,
  url: string,
  attempt: number,
  inList: boolean,
): { gate: RetryGate; delayMs: number; allowed: boolean } {
  const u = String(url || '');
  const next: RetryGate = {
    inflight: { ...gate.inflight },
    retries: gate.retries,
    dead: [...gate.dead],
  };
  if (!u) return { gate: next, delayMs: 0, allowed: false };
  if (next.dead.includes(u)) return { gate: next, delayMs: 0, allowed: false };
  if ((next.inflight[u] || 0) > 0) return { gate: next, delayMs: 0, allowed: false };
  if (!shouldRetry(attempt, inList)) {
    if (!next.dead.includes(u)) next.dead.push(u);
    return { gate: next, delayMs: 0, allowed: false };
  }
  next.inflight[u] = (next.inflight[u] || 0) + 1;
  next.retries += 1;
  return { gate: next, delayMs: retryDelayMs(attempt), allowed: true };
}

/** Called when the scheduled retry has actually started loading. */
export function clearRetry(gate: RetryGate, url: string): RetryGate {
  const u = String(url || '');
  const inflight = { ...gate.inflight };
  if (inflight[u]) {
    inflight[u] -= 1;
    if (inflight[u] <= 0) delete inflight[u];
  }
  return { inflight, retries: gate.retries, dead: [...gate.dead] };
}

// ── loader state machine (what the screen renders) ──────────────────────────
export type ImageStatus = 'rejected' | 'loading' | 'ready' | 'missing';

export interface ImageMachineState {
  status: ImageStatus;
  attempt: number;
  /** Bumped on every retry so <Image key> remounts and re-requests. */
  nonce: number;
}

export type ImageEvent =
  | { type: 'load' }
  | { type: 'error'; inList: boolean }
  | { type: 'retry' }
  | { type: 'reset'; ok: boolean };

export const initialImageState = (ok: boolean): ImageMachineState => ({
  status: ok ? 'loading' : 'rejected', attempt: 0, nonce: 0,
});

/**
 * Pure transition:
 *   error + budget  → stays 'loading', attempt+1, nonce+1 (screen schedules)
 *   error + no budget → 'missing' (placeholder, never a broken box)
 *   load            → 'ready'
 */
export function imageReducer(state: ImageMachineState, ev: ImageEvent): ImageMachineState {
  switch (ev.type) {
    case 'load':
      return { ...state, status: 'ready' };
    case 'error':
      if (shouldRetry(state.attempt, ev.inList)) {
        return { status: 'loading', attempt: state.attempt + 1, nonce: state.nonce + 1 };
      }
      return { ...state, status: 'missing' };
    case 'retry':
      return { ...state, status: 'loading', nonce: state.nonce + 1 };
    case 'reset':
      return initialImageState(ev.ok);
    default:
      return state;
  }
}

/** Does the screen draw the photo (or a spinner) at this state? */
export function imageVisible(state: ImageMachineState): boolean {
  return state.status === 'loading' || state.status === 'ready';
}
