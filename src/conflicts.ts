// ── Offline/online sync conflicts: detection + deterministic resolution ─────
// The outbox pushes local writes; pulls apply remote rows. Two devices (or a
// re-install) can touch the same row, so a pull may arrive for a row that is
// still pending locally. Policy: DETECT, resolve by a documented rule, and
// keep the loser — never silently drop a version.
//
// Rules (documented, tested, deterministic):
//   1. Immutable ledgers (stock_ledger, khata_entries, invoice_lines, returns,
//      supplier_payments, daily_closings, audit_log): remote-wins on identical
//      id (same business event), otherwise both are kept — ledgers are never
//      merged field-by-field.
//   2. Stock-bearing rows (items): qty is DERIVED from the ledger, so a remote
//      qty never overwrites the locally recomputed one; descriptive fields take
//      the newer side (by updated_at), field by field.
//   3. Money documents (invoices, supplier_invoices, quotations): totals are
//      never field-merged. A strictly newer version wins (LWW); on an identical
//      timestamp BOTH versions are kept (keep-both) and the owner is shown the
//      conflict — the rule is symmetric, so two phones always agree.
//   4. Everything else: newer updated_at wins (LWW), ties broken by the
//      lexicographically larger id-version string so two devices agree.

export type ConflictOutcome = 'remote-wins' | 'local-wins' | 'merged' | 'keep-both';

export interface ConflictRecord {
  table: string;
  rowId: string;
  outcome: ConflictOutcome;
  rule: string;
  /** The version that did NOT win — kept for the owner to inspect. */
  loser: Record<string, unknown> | null;
  /** Fields taken from the remote row (empty for pure wins). */
  fieldsFromRemote: string[];
}

export const IMMUTABLE_LEDGER_TABLES = [
  'stock_ledger', 'khata_entries', 'invoice_lines', 'returns', 'supplier_payments',
  'daily_closings', 'audit_log', 'stock_transfers', 'po_lines', 'quotation_lines',
  'warranty_events',
];

/** Tables where qty is derived from the ledger and must never be overwritten. */
export const DERIVED_QTY_TABLES = ['items'];

/** Money documents: never field-merged; ties keep BOTH versions (symmetric). */
export const MONEY_TABLES = ['invoices', 'supplier_invoices', 'quotations'];

export function isImmutableLedger(table: string): boolean {
  return IMMUTABLE_LEDGER_TABLES.includes(table);
}

export function isDerivedQtyTable(table: string): boolean {
  return DERIVED_QTY_TABLES.includes(table);
}

export function isMoneyTable(table: string): boolean {
  return MONEY_TABLES.includes(table);
}

function ts(row: Record<string, unknown> | null | undefined): number {
  if (!row) return 0;
  const v = Number(row.updated_at ?? row.updatedAt ?? row.created_at ?? row.createdAt ?? 0);
  return Number.isFinite(v) ? v : 0;
}

function sameJson(a: unknown, b: unknown): boolean {
  try { return JSON.stringify(a) === JSON.stringify(b); } catch { return false; }
}

/**
 * Decide what to do with a pulled row that collides with a local one.
 * `localDirty` = the local row still has a pending outbox entry.
 */
export function resolveConflict(input: {
  table: string;
  local: Record<string, unknown> | null;
  remote: Record<string, unknown> | null;
  localDirty?: boolean;
}): ConflictRecord {
  const { table, local, remote } = input;
  const rowId = String((remote && (remote.id ?? remote.ID)) ?? (local && (local.id ?? local.ID)) ?? '');

  if (!local && remote) return { table, rowId, outcome: 'remote-wins', rule: 'insert', loser: null, fieldsFromRemote: [] };
  if (local && !remote) return { table, rowId, outcome: 'local-wins', rule: 'local-only row', loser: null, fieldsFromRemote: [] };
  if (!local || !remote) return { table, rowId, outcome: 'local-wins', rule: 'no data', loser: null, fieldsFromRemote: [] };

  if (sameJson(local, remote)) {
    return { table, rowId, outcome: 'local-wins', rule: 'identical — nothing to do', loser: null, fieldsFromRemote: [] };
  }

  if (isImmutableLedger(table)) {
    // Same business event ⇒ same content is expected. Different content with the
    // same id means two real events collided: keep both, never merge money.
    const localTs = ts(local);
    const remoteTs = ts(remote);
    if (localTs === remoteTs) {
      return { table, rowId, outcome: 'remote-wins', rule: 'immutable ledger row, same timestamp — remote is authoritative', loser: local, fieldsFromRemote: [] };
    }
    return {
      table, rowId, outcome: 'keep-both',
      rule: 'immutable ledger row differs — both events kept (loser archived, id suffixed on re-import)',
      loser: remoteTs > localTs ? local : remote,
      fieldsFromRemote: [],
    };
  }

  if (isDerivedQtyTable(table)) {
    // qty comes from the ledger on this device; description/tax/price follow the newer side.
    const remoteNewer = ts(remote) > ts(local);
    const merged: Record<string, unknown> = { ...local };
    const fieldsFromRemote: string[] = [];
    for (const key of Object.keys(remote)) {
      if (key === 'qty' || key === 'id' || key === 'updated_at' || key === 'updatedAt') continue;
      if (sameJson(local[key], remote[key])) continue;
      if (remoteNewer) { merged[key] = remote[key]; fieldsFromRemote.push(key); }
    }
    if (remoteNewer && fieldsFromRemote.length) {
      return { table, rowId, outcome: 'merged', rule: 'qty stays ledger-derived; newer remote descriptive fields applied', loser: local, fieldsFromRemote };
    }
    return {
      table, rowId, outcome: 'local-wins',
      rule: remoteNewer ? 'remote had nothing new (qty never overwritten)' : 'local is newer; remote kept as loser',
      loser: remote, fieldsFromRemote: [],
    };
  }

  const localTs = ts(local);
  const remoteTs = ts(remote);
  if (isMoneyTable(table) && localTs === remoteTs) {
    // Two versions of one money document with no clock to separate them: keep
    // both and let the owner look. Never silently pick a total.
    return {
      table, rowId, outcome: 'keep-both',
      rule: 'money document differs with identical timestamps — both versions kept for review',
      loser: remote, fieldsFromRemote: [],
    };
  }
  if (remoteTs > localTs) {
    return { table, rowId, outcome: 'remote-wins', rule: 'newer updated_at (LWW)', loser: local, fieldsFromRemote: [] };
  }
  if (remoteTs < localTs) {
    return { table, rowId, outcome: 'local-wins', rule: 'newer updated_at (LWW)', loser: remote, fieldsFromRemote: [] };
  }
  // Same timestamp on two devices: deterministic, both sides agree.
  const localKey = JSON.stringify(local);
  const remoteKey = JSON.stringify(remote);
  const remoteWins = remoteKey > localKey;
  return {
    table, rowId,
    outcome: remoteWins ? 'remote-wins' : 'local-wins',
    rule: 'identical timestamps — deterministic content tie-break',
    loser: remoteWins ? local : remote,
    fieldsFromRemote: [],
  };
}

/** True when the outcome means the pulled row should be applied locally. */
export function appliesRemote(outcome: ConflictOutcome): boolean {
  return outcome === 'remote-wins' || outcome === 'merged';
}
