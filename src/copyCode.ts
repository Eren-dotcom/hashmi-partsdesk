// ── Tap-to-copy codes (v1.2.8, item G) ───────────────────────────────────────
// A counter needs the OEM number or the part number on the clipboard in one tap
// — to paste into WhatsApp, a supplier site or a GST invoice. This module is the
// pure core (targets, labels, toast text) plus one thin clipboard call, so the
// behaviour is testable without a device.
//
// Rules:
//   * Only REAL values are offered. An empty OEM never becomes a copy chip.
//   * The same value is never offered twice under two labels (catalogue rows
//     often carry the same string in oem and part_number).
//   * The clipboard call never throws: if the native module is missing the
//     caller gets `false` and shows an honest message instead of a fake
//     "copied".
//   * The toast always states WHAT was copied and the value, so a mis-tap is
//     obvious immediately.

import type { CataloguePart } from './semantic';

export type CopyKind = 'oem' | 'partNumber' | 'sku' | 'barcode' | 'name';

export interface CopyTarget {
  kind: CopyKind;
  /** Plain-English label used in the toast and the accessibility label. */
  label: string;
  value: string;
}

export const COPY_LABELS: Record<CopyKind, string> = {
  oem: 'OEM number',
  partNumber: 'Part number',
  sku: 'SKU',
  barcode: 'Barcode',
  name: 'Part name',
};

const clean = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

/** Only genuine, short, code-like values are copy targets (never a long name). */
function isCopyableCode(v: string): boolean {
  if (!v) return false;
  if (v.length > 48) return false;
  return /[0-9A-Za-z\u0900-\u097f]/.test(v);
}

export interface CopySourceLike {
  oem?: string;
  partNumber?: string;
  sku?: string;
  barcode?: string;
  name?: string;
}

/**
 * Every copy target for a part / inventory item, in priority order
 * (OEM → part number → SKU → barcode), deduped by VALUE.
 */
export function copyTargets(item: CopySourceLike | null | undefined): CopyTarget[] {
  if (!item) return [];
  const out: CopyTarget[] = [];
  const seen = new Set<string>();
  const push = (kind: CopyKind, raw: unknown) => {
    const value = clean(raw);
    if (!isCopyableCode(value)) return;
    const key = value.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ kind, label: COPY_LABELS[kind], value });
  };
  push('oem', item.oem);
  push('partNumber', item.partNumber);
  push('sku', item.sku);
  push('barcode', item.barcode);
  return out;
}

/** The one target a long-press in a list copies (OEM first, else part number). */
export function primaryCopyTarget(item: CopySourceLike | null | undefined): CopyTarget | null {
  const targets = copyTargets(item);
  return targets.length ? targets[0] : null;
}

/** Copy targets for a catalogue part (maps the catalogue field names). */
export function copyTargetsForPart(part: CataloguePart | null | undefined): CopyTarget[] {
  if (!part) return [];
  return copyTargets({
    oem: part.oem,
    partNumber: part.partNumber,
    barcode: part.barcode,
    name: part.name,
  });
}

/** "OEM number copied · 55810-63J00" — always states what and which value. */
export function copiedToastText(target: CopyTarget | null): string {
  if (!target || !target.value) return 'Nothing to copy';
  return `${target.label} copied · ${target.value}`;
}

/** Honest failure text (never pretend the copy worked). */
export const COPY_FAILED_TEXT = 'Could not copy — long-press the code and copy it manually';

/** Accessibility label for a copy control: "Copy OEM number 55810-63J00". */
export function copyAccessibilityLabel(target: CopyTarget | null): string {
  if (!target) return 'Copy code';
  return `Copy ${target.label} ${target.value}`;
}

/**
 * Put a value on the clipboard. Resolves `false` (never throws) when the
 * clipboard module is unavailable or refuses, so screens can show
 * COPY_FAILED_TEXT instead of lying.
 */
export async function copyToClipboard(value: string): Promise<boolean> {
  const v = clean(value);
  if (!v) return false;
  try {
    // Lazy import: the clipboard module is only touched when the user copies.
    const mod = await import('expo-clipboard');
    const fn = (mod as unknown as { setStringAsync?: (s: string) => Promise<boolean> }).setStringAsync;
    if (typeof fn !== 'function') return false;
    await fn(v);
    return true;
  } catch {
    return false;
  }
}

/** Copy + return the toast text to show (single call for screens). */
export async function copyAndDescribe(target: CopyTarget | null): Promise<{ ok: boolean; toast: string }> {
  if (!target) return { ok: false, toast: 'Nothing to copy' };
  const ok = await copyToClipboard(target.value);
  return { ok, toast: ok ? copiedToastText(target) : COPY_FAILED_TEXT };
}
