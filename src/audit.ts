// ── Audit trail: who / when / what / before-after, tamper-evident chain ─────
// Every sensitive action (price change, stock adjustment, delete, role change,
// invoice issue/void, closing lock) appends an entry. Entries form a HASH CHAIN:
// each entry stores the previous entry's hash, so editing or removing an old
// row breaks verification. This is tamper-EVIDENT (FNV-1a chain), not
// cryptographic signing — stated honestly in the UI and the report.

export type AuditAction =
  | 'price.change' | 'stock.adjust' | 'item.delete' | 'item.restore'
  | 'role.change' | 'staff.create' | 'invoice.create' | 'invoice.void'
  | 'closing.lock' | 'closing.reopen' | 'quotation.convert' | 'warranty.claim'
  | 'conflict.resolved' | 'catalogue.normalize' | 'settings.change';

export interface AuditInput {
  action: AuditAction;
  entity: string;
  entityId: string;
  actor: string;
  at: number;
  before?: Record<string, unknown> | null;
  after?: Record<string, unknown> | null;
  note?: string;
}

export interface AuditEntry extends AuditInput {
  seq: number;
  prevHash: string;
  hash: string;
}

/** Stable JSON (sorted keys) so the same data always hashes the same. */
export function stableJson(value: unknown): string {
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') {
      const out: Record<string, unknown> = {};
      for (const k of Object.keys(v as Record<string, unknown>).sort()) out[k] = walk((v as Record<string, unknown>)[k]);
      return out;
    }
    return v;
  };
  try { return JSON.stringify(walk(value ?? null)); } catch { return 'null'; }
}

/** FNV-1a 32-bit over UTF-8 — small, dependency-free, deterministic. */
export function hashHex(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h ^= c & 0xff;
    h = Math.imul(h, 0x01000193) >>> 0;
    h ^= (c >>> 8) & 0xff;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

export const GENESIS_HASH = '00000000';

/** Append one entry to a chain (pure). */
export function appendAudit(chain: AuditEntry[], input: AuditInput): AuditEntry {
  const prev = chain.length ? chain[chain.length - 1] : null;
  const seq = prev ? prev.seq + 1 : 1;
  const prevHash = prev ? prev.hash : GENESIS_HASH;
  const payload = stableJson({
    seq, prevHash, action: input.action, entity: input.entity, entityId: input.entityId,
    actor: input.actor, at: input.at, before: input.before ?? null, after: input.after ?? null, note: input.note ?? '',
  });
  return { ...input, seq, prevHash, hash: hashHex(payload) };
}

export interface AuditVerification {
  ok: boolean;
  /** Index of the first broken entry (-1 when the chain is intact). */
  brokenAt: number;
  reason: string;
}

/** Verify the whole chain: sequence, linkage and per-entry hash. */
export function verifyAuditChain(chain: AuditEntry[]): AuditVerification {
  let prevHash = GENESIS_HASH;
  for (let i = 0; i < chain.length; i++) {
    const e = chain[i];
    if (e.seq !== i + 1) return { ok: false, brokenAt: i, reason: `entry ${i + 1} has seq ${e.seq} (a row was removed or reordered)` };
    if (e.prevHash !== prevHash) return { ok: false, brokenAt: i, reason: `entry ${i + 1} does not link to the previous hash (chain broken)` };
    const payload = stableJson({
      seq: e.seq, prevHash: e.prevHash, action: e.action, entity: e.entity, entityId: e.entityId,
      actor: e.actor, at: e.at, before: e.before ?? null, after: e.after ?? null, note: e.note ?? '',
    });
    const expected = hashHex(payload);
    if (expected !== e.hash) return { ok: false, brokenAt: i, reason: `entry ${i + 1} content was modified after it was written` };
    prevHash = e.hash;
  }
  return { ok: true, brokenAt: -1, reason: chain.length ? `${chain.length} entries verified` : 'no entries yet' };
}

/** Field-level diff used for before/after (only changed keys, sorted). */
export function diffFields(before: Record<string, unknown> | null | undefined, after: Record<string, unknown> | null | undefined): string[] {
  const a = before || {};
  const b = after || {};
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...keys].filter((k) => stableJson(a[k]) !== stableJson(b[k])).sort();
}

export const AUDIT_ACTION_LABEL: Record<AuditAction, string> = {
  'price.change': 'Price changed',
  'stock.adjust': 'Stock adjusted',
  'item.delete': 'Item deleted',
  'item.restore': 'Item restored',
  'role.change': 'Role changed',
  'staff.create': 'Staff added',
  'invoice.create': 'Invoice issued',
  'invoice.void': 'Invoice cancelled',
  'closing.lock': 'Day closed & locked',
  'closing.reopen': 'Day reopened',
  'quotation.convert': 'Quotation converted to bill',
  'warranty.claim': 'Warranty claim',
  'conflict.resolved': 'Sync conflict resolved',
  'catalogue.normalize': 'Catalogue data cleanup',
  'settings.change': 'Settings changed',
};
