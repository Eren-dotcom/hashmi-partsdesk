// ── Local error log (v1.2.5 crash fix) ───────────────────────────────────────
// A render/query throw used to reach the user as a force-close with no trace.
// Now the ErrorBoundary records what happened ON THIS PHONE (last 10 entries,
// capped in size) in the settings KV store, so the shop owner can read it in
// the app instead of guessing, and so a fix can start from a real message.
//
// Pure helpers first (unit-tested), storage second. No network, ever.

import { getSetting, setSetting } from './db';

export const ERROR_LOG_KEY = 'error_log_v1';
export const ERROR_LOG_MAX = 10;
export const ERROR_MESSAGE_MAX = 300;
export const ERROR_DETAIL_MAX = 600;

export interface LocalErrorEntry {
  at: number;
  where: string;
  message: string;
  detail: string;
}

function clip(text: string, max: number): string {
  const t = (text || '').replace(/\s+/g, ' ').trim();
  return t.length <= max ? t : `${t.slice(0, Math.max(0, max - 1))}…`;
}

/** Normalise anything thrown into a storable entry (never throws). */
export function toErrorEntry(where: string, error: unknown, at: number = Date.now()): LocalErrorEntry {
  let message = 'Unknown error';
  let detail = '';
  if (error instanceof Error) {
    message = error.message || error.name || 'Error';
    detail = clip(error.stack || '', ERROR_DETAIL_MAX);
  } else if (typeof error === 'string') {
    message = error;
  } else if (error && typeof error === 'object') {
    const anyErr = error as { message?: unknown; stack?: unknown };
    message = typeof anyErr.message === 'string' ? anyErr.message : JSON.stringify(error).slice(0, ERROR_MESSAGE_MAX);
    detail = typeof anyErr.stack === 'string' ? clip(anyErr.stack, ERROR_DETAIL_MAX) : '';
  }
  return { at: Math.max(0, Math.floor(at)), where: clip(where || 'app', 60), message: clip(message, ERROR_MESSAGE_MAX), detail };
}

/** Newest-first, size-capped list. Pure: same input → same output. */
export function pushErrorEntry(
  entries: LocalErrorEntry[],
  entry: LocalErrorEntry,
  max: number = ERROR_LOG_MAX,
): LocalErrorEntry[] {
  const cap = Math.max(1, Math.floor(Number.isFinite(max) ? max : ERROR_LOG_MAX));
  const list = Array.isArray(entries) ? entries.filter((e) => e && typeof e.message === 'string') : [];
  return [entry, ...list].slice(0, cap);
}

export function parseErrorLog(raw: string): LocalErrorEntry[] {
  try {
    const parsed = JSON.parse(raw || '[]');
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((e) => e && typeof e === 'object' && typeof (e as LocalErrorEntry).message === 'string')
      .slice(0, ERROR_LOG_MAX)
      .map((e) => ({
        at: Math.max(0, Math.floor(Number((e as LocalErrorEntry).at) || 0)),
        where: clip(String((e as LocalErrorEntry).where || 'app'), 60),
        message: clip(String((e as LocalErrorEntry).message || ''), ERROR_MESSAGE_MAX),
        detail: clip(String((e as LocalErrorEntry).detail || ''), ERROR_DETAIL_MAX),
      }));
  } catch {
    return [];
  }
}

export async function readLocalErrors(): Promise<LocalErrorEntry[]> {
  try {
    return parseErrorLog(await getSetting(ERROR_LOG_KEY, '[]'));
  } catch {
    return [];
  }
}

/** Best-effort local log — never throws, never blocks the UI. */
export async function logLocalError(where: string, error: unknown): Promise<void> {
  try {
    const entry = toErrorEntry(where, error);
    const existing = await readLocalErrors();
    await setSetting(ERROR_LOG_KEY, JSON.stringify(pushErrorEntry(existing, entry)));
  } catch {
    // Logging must never be the reason something fails.
  }
}

export async function clearLocalErrors(): Promise<void> {
  try {
    await setSetting(ERROR_LOG_KEY, '[]');
  } catch {
    // ignore
  }
}
