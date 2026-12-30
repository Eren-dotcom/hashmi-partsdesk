// ── v1.2.7 AI re-rank guard ─────────────────────────────────────────────────
// The AI re-rank (MiniLM embeddings) crashed the app when it ran while the user
// typed. Loading onnxruntime + the model is the heavy part; doing it per query,
// with no timeout and no memory check, is what killed the process.
//
// This module is the pure policy layer. It answers, for every attempt:
//   * may we try at all?   (explicit opt-in, not auto-disabled, model not loading)
//   * may we try NOW?      (memory headroom, in-flight guard, cooldown)
//   * what happened?       (success / failure / timeout / low memory)
// and it decides when to auto-disable — persisted, so a phone that cannot run
// the model never enters a crash-loop. The UI then shows exactly:
//   “AI re-rank unavailable on this phone, normal search working”
//
// Nothing here touches React, the DB or the native module: the caller injects
// the probe + the runner, so every rule is unit-testable.

export const RERANK_UNAVAILABLE_TEXT = 'AI re-rank unavailable on this phone, normal search working';

/** Failure threshold before the feature disables itself for good. */
export const MAX_RERANK_FAILURES = 2;
/** A single inference attempt may not block the UI longer than this. */
export const RERANK_TIMEOUT_MS = 1200;
/** Only a visible page is ever re-ranked (the v1.2.5 page cap). */
export const RERANK_MAX_ROWS = 30;
/** Minimum free memory (MB, best-effort) required before loading the model. */
export const RERANK_MIN_FREE_MB = 180;
/** How long to wait after a failure before trying again in the same session. */
export const RERANK_COOLDOWN_MS = 30_000;

export type RerankStatus = 'idle' | 'ready' | 'loading' | 'failed' | 'disabled' | 'low_memory';

export interface RerankState {
  /** User's explicit opt-in (persisted setting). */
  optedIn: boolean;
  /** Auto-disabled after repeated failures / low memory (persisted). */
  autoDisabled: boolean;
  /** Consecutive failures in this session. */
  failures: number;
  /** Last failure time (ms epoch) for the cooldown. */
  lastFailureAt: number;
  /** Model load state. */
  status: RerankStatus;
  /** True while an inference is in flight (never run two at once). */
  busy: boolean;
  /** Query generation that produced the in-flight inference. */
  generation: number;
}

export function initialRerankState(optedIn = false): RerankState {
  return { optedIn, autoDisabled: false, failures: 0, lastFailureAt: 0, status: 'idle', busy: false, generation: 0 };
}

export interface RerankGateInput {
  state: RerankState;
  /** Free memory in MB when known; undefined/null = unknown (be permissive). */
  freeMemMb?: number | null;
  now?: number;
  /** Rows the page actually has (a rerank of 0 rows is pointless). */
  pageRows?: number;
}

export interface RerankGate {
  allowed: boolean;
  reason:
    | 'ok'
    | 'not_opted_in'
    | 'auto_disabled'
    | 'busy'
    | 'cooldown'
    | 'low_memory'
    | 'nothing_to_rank'
    | 'model_failed';
}

/**
 * Should an inference run right now? Every refusal is explicit so the UI can
 * explain it (and so a refusal can never be a silent no-op).
 */
export function canRerank(input: RerankGateInput): RerankGate {
  const st = input.state;
  if (!st || !st.optedIn) return { allowed: false, reason: 'not_opted_in' };
  if (st.autoDisabled) return { allowed: false, reason: 'auto_disabled' };
  if (st.status === 'failed' || st.status === 'disabled') return { allowed: false, reason: 'model_failed' };
  if (st.busy) return { allowed: false, reason: 'busy' };
  if ((input.pageRows ?? 1) <= 0) return { allowed: false, reason: 'nothing_to_rank' };
  const now = input.now ?? Date.now();
  if (st.lastFailureAt && now - st.lastFailureAt < RERANK_COOLDOWN_MS) return { allowed: false, reason: 'cooldown' };
  const mem = input.freeMemMb;
  if (typeof mem === 'number' && mem >= 0 && mem < RERANK_MIN_FREE_MB) return { allowed: false, reason: 'low_memory' };
  return { allowed: true, reason: 'ok' };
}

export interface RerankOutcome {
  ok: boolean;
  /** 'timeout' and 'low_memory' are logged distinctly so support can see why. */
  failure: '' | 'timeout' | 'low_memory' | 'native_error' | 'stale';
}

/** A timeout races the inference; it is never allowed to hang the screen. */
export function withRerankTimeout<T>(run: () => Promise<T>, ms = RERANK_TIMEOUT_MS): Promise<{ ok: true; value: T } | { ok: false; failure: 'timeout' | 'native_error' }> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeout = new Promise<{ ok: false; failure: 'timeout' }>((resolve) => {
    timer = setTimeout(() => resolve({ ok: false, failure: 'timeout' }), Math.max(50, ms));
  });
  const work = Promise.resolve()
    .then(run)
    .then((value) => ({ ok: true as const, value }))
    .catch(() => ({ ok: false as const, failure: 'native_error' as const }));
  return Promise.race([work, timeout]).finally(() => { if (timer) clearTimeout(timer); });
}

/**
 * Fold an outcome back into the state. Failure counting, cooldown and the
 * persisted auto-disable decision all live here (deterministic + testable).
 */
export function applyRerankOutcome(state: RerankState, outcome: RerankOutcome, now = Date.now()): RerankState {
  if (outcome.ok) {
    return { ...state, busy: false, status: 'ready', failures: 0, lastFailureAt: 0 };
  }
  if (outcome.failure === 'stale') {
    // A stale result is not a failure — the user typed on. Just release the lock.
    return { ...state, busy: false };
  }
  const failures = state.failures + 1;
  const disable = outcome.failure === 'low_memory' || failures >= MAX_RERANK_FAILURES;
  return {
    ...state,
    busy: false,
    failures,
    lastFailureAt: now,
    status: disable ? 'disabled' : 'failed',
    autoDisabled: state.autoDisabled || disable,
  };
}

/** The banner the screen shows. '' means "no banner". */
export function rerankBanner(state: RerankState, lastReason?: string): string {
  if (state.autoDisabled || state.status === 'disabled' || state.status === 'failed' || lastReason === 'model_failed') {
    return RERANK_UNAVAILABLE_TEXT;
  }
  return '';
}

/** The two persisted setting keys, in one place so screens cannot drift. */
export const RERANK_SETTING_KEYS = { optIn: 'search_embeddings', autoDisabled: 'ai_rerank_auto_disabled' } as const;

/** Persisted flags (settings keys) — the screen stores/restores just these. */
export interface RerankPersisted {
  optedIn: boolean;
  autoDisabled: boolean;
}

export function readPersisted(optedInRaw: string, disabledRaw: string): RerankPersisted {
  return { optedIn: optedInRaw === '1', autoDisabled: disabledRaw === '1' };
}

export function persistedValues(p: RerankPersisted): { optIn: string; disabled: string } {
  return { optIn: p.optedIn ? '1' : '0', disabled: p.autoDisabled ? '1' : '0' };
}

/** Only ever hand the visible page to the model (≤30 rows), never the pool. */
export function clampRerankRows<T>(rows: T[] | null | undefined): T[] {
  return Array.isArray(rows) ? rows.slice(0, RERANK_MAX_ROWS) : [];
}

/** True when the caller's generation is still current (stale-query cancel). */
export function isCurrentGeneration(inflight: number, current: number): boolean {
  return inflight > 0 && inflight === current;
}
