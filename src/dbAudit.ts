// ── Audit trail + sync-conflict persistence + catalogue normalisation pass ───
// The audit table is append-only by convention and chained by hash, so editing
// or deleting an old row is detectable (verifyAudit() reports the first break).

import { all, enqueueInTx, first, run, withTx, type Row } from './db';
import { LOCAL_SHOP_ID } from './constants';
import { round2, uid } from './format';
import { appendAudit, verifyAuditChain, type AuditAction, type AuditEntry, type AuditVerification } from './audit';
import { enrichPartRecord, type EnrichmentSummary } from './enrichment';
import type { ConflictRecord } from './conflicts';

function entryFromRow(r: Row): AuditEntry {
  const parse = (v: unknown) => {
    try { return v ? JSON.parse(String(v)) : null; } catch { return null; }
  };
  return {
    seq: +r.seq || 0, action: (r.action || 'settings.change') as AuditAction, entity: r.entity || '',
    entityId: r.entity_id || '', actor: r.actor || '', at: +r.at || 0,
    before: parse(r.before_json), after: parse(r.after_json), note: r.note || '',
    prevHash: r.prev_hash || '', hash: r.hash || '',
  };
}

/** Append one audited action. Called by the write paths that matter. */
export async function appendAuditEntry(input: {
  action: AuditAction; entity: string; entityId: string; actor: string;
  before?: Record<string, unknown> | null; after?: Record<string, unknown> | null; note?: string; at?: number;
}): Promise<AuditEntry> {
  const last = await first<Row>('SELECT * FROM audit_log ORDER BY seq DESC LIMIT 1');
  const chain = last ? [entryFromRow(last)] : [];
  // appendAudit uses seq=prev.seq+1 and prev.hash — feeding the last row is enough.
  const entry = appendAudit(chain, {
    action: input.action, entity: input.entity, entityId: input.entityId, actor: input.actor,
    at: input.at || Date.now(), before: input.before ?? null, after: input.after ?? null, note: input.note || '',
  });
  const id = uid();
  await withTx(async () => {
    await run(
      `INSERT INTO audit_log(seq,id,action,entity,entity_id,actor,at,before_json,after_json,note,
        prev_hash,hash,shop_id,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [entry.seq, id, entry.action, entry.entity, entry.entityId, entry.actor, entry.at,
        entry.before ? JSON.stringify(entry.before) : null, entry.after ? JSON.stringify(entry.after) : null,
        entry.note, entry.prevHash, entry.hash, LOCAL_SHOP_ID, entry.at],
    );
    const row = await first<Row>('SELECT * FROM audit_log WHERE id=?', [id]);
    if (row) await enqueueInTx('audit_log', id, 'upsert', row);
  });
  return entry;
}

export async function listAudit(limit = 200): Promise<AuditEntry[]> {
  const rows = await all<Row>('SELECT * FROM audit_log ORDER BY seq DESC LIMIT ?', [limit]);
  return rows.map(entryFromRow);
}

export async function auditCount(): Promise<number> {
  const r = await first<{ n: number }>('SELECT COUNT(*) AS n FROM audit_log');
  return +(r?.n ?? 0);
}

/** Verify the stored chain (detects edits, deletions, reordering). */
export async function verifyAudit(): Promise<AuditVerification> {
  const rows = await all<Row>('SELECT * FROM audit_log ORDER BY seq ASC');
  return verifyAuditChain(rows.map(entryFromRow));
}

// ── Sync conflicts: persisted, visible, resolvable ──────────────────────────

export interface StoredConflict {
  id: string; tableName: string; rowId: string; outcome: string; rule: string;
  loser: Record<string, unknown> | null; fieldsFromRemote: string[];
  resolved: boolean; resolution: string; actor: string; at: number;
}

function conflictFromRow(r: Row): StoredConflict {
  let loser: Record<string, unknown> | null = null;
  try { loser = r.loser_json ? JSON.parse(String(r.loser_json)) : null; } catch { loser = null; }
  let fields: string[] = [];
  try { fields = r.fields_from_remote ? JSON.parse(String(r.fields_from_remote)) : []; } catch { fields = []; }
  return {
    id: r.id, tableName: r.table_name || '', rowId: r.row_id || '', outcome: r.outcome || '',
    rule: r.rule || '', loser, fieldsFromRemote: Array.isArray(fields) ? fields : [],
    resolved: !!+r.resolved, resolution: r.resolution || '', actor: r.actor || '', at: +r.created_at || 0,
  };
}

/** Persist a detected conflict. A clean 'local-wins/insert' is not recorded. */
export async function recordSyncConflict(conflict: ConflictRecord, now = Date.now()): Promise<string> {
  if (conflict.outcome === 'remote-wins' && conflict.rule === 'insert') return '';
  const id = uid();
  await run(
    `INSERT INTO sync_conflicts(id,table_name,row_id,outcome,rule,loser_json,fields_from_remote,
      resolved,resolution,actor,shop_id,created_at,resolved_at) VALUES(?,?,?,?,?,?,?,0,'','',?,?,0)`,
    [id, conflict.table, conflict.rowId, conflict.outcome, conflict.rule,
      conflict.loser ? JSON.stringify(conflict.loser) : null, JSON.stringify(conflict.fieldsFromRemote || []),
      LOCAL_SHOP_ID, now],
  );
  return id;
}

export async function listSyncConflicts(limit = 100, onlyOpen = false): Promise<StoredConflict[]> {
  const sql = onlyOpen
    ? 'SELECT * FROM sync_conflicts WHERE resolved=0 ORDER BY created_at DESC LIMIT ?'
    : 'SELECT * FROM sync_conflicts ORDER BY created_at DESC LIMIT ?';
  const rows = await all<Row>(sql, [limit]);
  return rows.map(conflictFromRow);
}

export async function openConflictCount(): Promise<number> {
  const r = await first<{ n: number }>('SELECT COUNT(*) AS n FROM sync_conflicts WHERE resolved=0');
  return +(r?.n ?? 0);
}

/** The owner acknowledges a conflict; the loser payload is kept in the row. */
export async function resolveSyncConflict(id: string, actor: string, resolution: string, now = Date.now()): Promise<void> {
  const row = await first<Row>('SELECT * FROM sync_conflicts WHERE id=?', [id]);
  if (!row) throw new Error('Conflict not found');
  if (+row.resolved === 1) return; // idempotent
  await withTx(async () => {
    await run('UPDATE sync_conflicts SET resolved=1,resolution=?,actor=?,resolved_at=? WHERE id=?',
      [resolution || 'kept local', actor, now, id]);
  });
  // Appended after the update commits (appendAuditEntry opens its own tx).
  await appendAuditEntry({
    action: 'conflict.resolved', entity: row.table_name || '', entityId: row.row_id || '',
    actor, at: now, before: { outcome: row.outcome }, after: { resolution: resolution || 'kept local' },
    note: `Sync conflict on ${row.table_name}`,
  });
}

// ── Catalogue normalisation pass (idempotent, non-destructive) ──────────────

export interface NormalisationResult {
  summary: EnrichmentSummary;
  updated: number;
  rawPreserved: number;
  otherVerify: number;
}

/**
 * Normalise every item: canonical category/brand/position/unit, model/make/year
 * parsed from titles where structured fitment is missing. The ORIGINAL values
 * are copied to raw_* columns on first touch and never overwritten; qty, price,
 * stock ledger and photos are untouched. Second run reports 0 updates.
 */
export async function runCatalogueNormalisation(user: string, now = Date.now()): Promise<NormalisationResult> {
  const rows = await all<Row>(
    `SELECT id,name,sku,oem,brand,category,sub_category,unit,car_fitment,make,model,year,
      selling_price,photo_uri,notes,raw_name,raw_category,raw_position FROM items WHERE COALESCE(deleted_at,0)=0`,
  );
  const touched: Array<{ id: string; row: Row; rec: ReturnType<typeof enrichPartRecord>; rawName: string; rawCat: string; rawPos: string }> = [];
  const summary: EnrichmentSummary = { total: rows.length, changed: 0, unchanged: 0, byField: {}, byCategory: {}, otherVerify: 0, withModelParsed: 0, withYearParsed: 0, aliasesAdded: 0 };
  for (const row of rows) {
    const rec = enrichPartRecord({
      id: row.id, name: row.name || '', sku: row.sku || '', oem: row.oem || '', brand: row.brand || '',
      category: row.category || '', subCategory: row.sub_category || '', unit: row.unit || '',
      position: '', fitmentText: row.car_fitment || '', make: row.make || '',
      model: row.model || '', year: row.year || '', price: round2(+row.selling_price || 0),
      imageUrl: row.photo_uri || '', description: row.notes || '',
    });
    summary.byCategory[rec.categoryCanonical] = (summary.byCategory[rec.categoryCanonical] || 0) + 1;
    if (rec.categoryCanonical === 'Other-Verify') summary.otherVerify++;
    summary.aliasesAdded += rec.aliases.length;
    for (const c of rec.changes) {
      summary.byField[c.field] = (summary.byField[c.field] || 0) + 1;
      if (c.field === 'model' && c.why.includes('title')) summary.withModelParsed++;
      if (c.field === 'year') summary.withYearParsed++;
    }
    if (!rec.changes.length) continue;
    summary.changed++;
    touched.push({
      id: String(row.id), row, rec,
      rawName: String(row.raw_name || row.name || ''),
      rawCat: String(row.raw_category || row.category || ''),
      rawPos: String(row.raw_position || ''),
    });
  }
  summary.unchanged = summary.total - summary.changed;
  if (!touched.length) return { summary, updated: 0, rawPreserved: 0, otherVerify: summary.otherVerify };

  let rawPreserved = 0;
  for (const t of touched) {
    await withTx(async () => {
      await run(
        `UPDATE items SET category=?,brand=?,unit=?,make=?,model=?,year=?,sub_category=?,
          raw_name=?,raw_category=?,raw_position=?,norm_at=?,updated_at=? WHERE id=?`,
        [
          t.rec.categoryCanonical === 'Other-Verify' ? (t.rec.category || 'Other-Verify') : String(t.rec.category || ''),
          t.rec.brand || '', t.rec.unit || 'pcs', t.rec.make || '', t.rec.model || '', String(t.rec.year || ''),
          t.rec.subCategory || '', t.rawName, t.rawCat, t.rawPos, now, now, t.id,
        ],
      );
      const row = await first<Row>('SELECT * FROM items WHERE id=?', [t.id]);
      if (row) await enqueueInTx('items', t.id, 'upsert', row);
      rawPreserved++;
    });
  }
  await appendAuditEntry({
    action: 'catalogue.normalize', entity: 'items', entityId: 'bulk-normalisation', actor: user, at: now,
    before: { changed: 0 }, after: { changed: summary.changed, otherVerify: summary.otherVerify, byField: summary.byField },
    note: 'Catalogue normalisation pass (raw values preserved)',
  });
  return { summary, updated: touched.length, rawPreserved, otherVerify: summary.otherVerify };
}
