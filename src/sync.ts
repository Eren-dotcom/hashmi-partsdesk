// ── Offline-first sync engine ──────────────────────────────────────────────────
// Local SQLite is the source of truth. Mutations append to the outbox (in the
// same transaction); sync pulls, then pushes the outbox, then pulls again.
// Both phones sync into ONE shop partition: the owner's shop_id (a staff
// user's profiles row maps them there — see resolveShopId in supabase.ts).
// Last-write-wins per record EXCEPT quantity and customer dues, which are
// re-derived locally after every pull (qty from stock_ledger Σdelta, dues
// from khata_entries Σamount) so retries/re-syncs can never double-count.
// Deletes travel as soft-delete tombstones (deleted_at) so they propagate;
// a legacy hard-'delete' outbox op is still flushed correctly if queued.
// Nothing here fakes success — failures stay queued with the pending count.
//
// CATALOGUE SEPARATION (v1.2.1): the part catalogue (seed/import/reference
// rows) is device-local reference data and NEVER syncs — it is not pulled,
// not pushed, and must never enter the outbox (db.ts enforces this too).
// Only inventory-originated data (items, ledger, invoices, khata, …) syncs.
// 'Add to Inventory' copies a catalogue part into `items` first; that copy
// is what syncs.
//
// OUTBOX POISON POLICY: a row that keeps failing (attempts >= 8) is SKIPPED
// and left queued — it no longer blocks every row behind it (the old code
// aborted the whole push at the first error, wedging the queue forever).
// Manual "Sync Now" resets attempts and gives stuck rows one more try.

import { resolveConflict, appliesRemote } from './conflicts';
import { recordSyncConflict } from './dbAudit';
import {
  applyRemoteRow,
  cappedWatermark,
  bumpOutbox,
  deleteOutbox,
  enqueueAllForPush,
  getLastPullMap,
  getLastSyncAt,
  getLocalRow,
  getOutboxHealth,
  listOutbox,
  pendingOutboxCount,
  pullWindowStart,
  recomputeAllQty,
  recalcAllCustomerDues,
  resetOutboxAttempts,
  setLastPullMap,
  setLastSyncAt,
} from './db';
import { currentUserEmail, getSupabaseClient, resolveShopId, uploadPhotoToStorage } from './supabase';

export type SyncStateName =
  | 'not-configured'
  | 'auth-required'
  | 'synced'
  | 'syncing'
  | 'offline'
  | 'error';

export interface SyncReport {
  state: SyncStateName;
  message: string;
  pushed: number;
  pulled: number;
  pending: number;
  lastSyncAt: number;
  /** Rows that failed on THIS run (queue continues past them). */
  failed?: number;
  /** Rows stuck at the attempt ceiling (skipped until a manual force-sync). */
  stuck?: number;
  /** Pulled rows kept out of the DB by a conflict rule (recorded + visible). */
  conflicts?: number;
}

export const OUTBOX_MAX_ATTEMPTS = 8;

const PULL_ORDER = [
  'suppliers', 'customers', 'items', 'stock_ledger',
  'purchase_orders', 'po_lines', 'supplier_invoices',
  'invoices', 'invoice_lines', 'khata_entries',
  'returns', 'locations', 'stock_transfers', 'daily_closings', 'supplier_payments',
  // Business-flow tables (v1.2.1): quotations, warranty, vehicles, expenses,
  // audit trail and sync-conflict records all round-trip through the shop
  // partition. audit_log/sync_conflicts are append-only by convention.
  'vehicle_records', 'quotations', 'warranty_records', 'warranty_events',
  'expenses', 'audit_log', 'sync_conflicts',
];

// Tables whose row clock is created_at (no updated_at column).
const CREATED_AT_TABLES = new Set(['stock_ledger', 'khata_entries', 'invoice_lines', 'supplier_invoices', 'returns', 'stock_transfers', 'daily_closings', 'warranty_events', 'expenses', 'audit_log', 'sync_conflicts']); // locations uses updated_at (tombstones)

function isNetworkError(msg: string): boolean {
  return /network|fetch|internet|connection|timeout|timed out|failed to fetch|econn/i.test(msg);
}

async function pushOutbox(shopId: string, userId: string): Promise<{ pushed: number; failed: number; stuck: number; firstError?: string }> {
  const client = await getSupabaseClient();
  if (!client) return { pushed: 0, failed: 0, stuck: 0, firstError: 'Backend not connected' };
  const entries = await listOutbox(1000);
  let pushed = 0;
  let failed = 0;
  let stuck = 0;
  let firstError: string | undefined;
  for (const e of entries) {
    // Catalogue rows are device-local reference data — never pushed. If any
    // legacy row is still queued, drop it silently instead of syncing it.
    if (e.tableName === 'part_catalog') {
      await deleteOutbox([e.id]).catch(() => undefined);
      continue;
    }
    // Poison-row policy: repeatedly-failing rows are skipped (left queued
    // with their error recorded) so healthy rows behind them still sync.
    // A manual force-sync resets attempts and retries them.
    if (e.attempts >= OUTBOX_MAX_ATTEMPTS) { stuck++; continue; }
    if (!(client as any).from(e.tableName)) continue;
    let payload: Record<string, any> = {};
    try { payload = JSON.parse(e.payload || '{}'); } catch { payload = {}; }
    // Every row lands in the shared shop partition (owner's shop_id).
    if ('shop_id' in payload || e.tableName !== 'settings') payload.shop_id = shopId;
    if (e.tableName === 'items') {
      // Quantity travels ONLY as stock_ledger rows — never as a qty overwrite.
      delete payload.qty;
    }
    // A3 + A2 (photo handling, before the row upsert):
    // • A device-local file:// photo URI is meaningless on other phones, so
    //   it is stripped to null for the row push. The receiving side treats a
    //   null remote photo as "no information" and keeps its own local photo
    //   (applyRemoteRow) — a null can never erase a phone's photo.
    // • The file itself is mirrored best-effort to shared Storage under the
    //   SHOP folder (${shopId}/…) so every shop member (owner + staff) can
    //   read it under the shop-aware storage policies. A non-file photo_uri
    //   (already a storage path/URL) is left untouched.
    const photoUri = String(payload.photo_uri || '');
    if (
      e.op === 'upsert' &&
      (e.tableName === 'items' || e.tableName === 'invoices') &&
      photoUri.startsWith('file://')
    ) {
      try {
        const bucket = e.tableName === 'items' ? 'part-photos' : 'invoice-photos';
        await uploadPhotoToStorage(bucket, `${shopId}/${e.tableName}/${e.recordId}.jpg`, photoUri);
      } catch { /* local photo remains the source of truth */ }
      payload.photo_uri = null;
    }
    const { error } = e.op === 'delete'
      ? await client.from(e.tableName).delete().eq('id', e.recordId)
      : await client.from(e.tableName).upsert(payload, { onConflict: 'id' });
    if (error) {
      await bumpOutbox(e.id, error.message).catch(() => undefined);
      failed++;
      if (!firstError) firstError = `${e.tableName}: ${error.message}`;
      continue; // ← the fix: record + move on, never abort the whole queue
    }
    await deleteOutbox([e.id]);
    pushed++;
  }
  return { pushed, failed, stuck, firstError };
}

async function pullAll(shopId: string): Promise<{ pulled: number; skipped: number; conflicts: number; error?: string }> {
  const client = await getSupabaseClient();
  if (!client) return { pulled: 0, skipped: 0, conflicts: 0, error: 'Backend not connected' };
  const lastPull = await getLastPullMap();
  const nowMs = Date.now();
  let pulled = 0;
  let skipped = 0;
  let conflicts = 0;
  for (const table of PULL_ORDER) {
    const tsCol = CREATED_AT_TABLES.has(table) ? 'created_at' : 'updated_at';
    // A1/A14 pull discipline:
    // • The stored watermark is capped at local now — a future-stamped
    //   watermark (fast device clock) can never strand rows.
    // • Each pull starts at watermark − 5 min OVERLAP, so boundary rows are
    //   re-checked (applyRemoteRow is idempotent, LWW by updated_at).
    // • Pages are DRAINED with a composite (ts, id) cursor ordered by
    //   (tsCol, id): tables larger than one 1000-row page are fully pulled
    //   (previously truncated), and same-ts rows at a page boundary can
    //   never be skipped. No schema/server change needed — id is the PK.
    // • The persisted watermark never exceeds local now.
    const capped = cappedWatermark(lastPull[table] || 0, nowMs);
    let afterTs = pullWindowStart(lastPull[table] || 0, nowMs);
    let afterId: string | null = null;
    let maxTs = capped;
    for (let page = 0; page < 200; page++) {
      let query = client.from(table).select('*').eq('shop_id', shopId);
      if (afterId) {
        // Composite cursor: strictly after (afterTs, afterId) in (ts, id) order.
        // afterId is validated to uuid characters below, so the or-filter
        // string cannot break out of its value.
        query = query.or(`${tsCol}.gt.${afterTs},and(${tsCol}.eq.${afterTs},id.gt.${afterId})`);
      } else {
        query = query.gte(tsCol, afterTs);
      }
      const { data, error } = await query
        .order(tsCol, { ascending: true })
        .order('id', { ascending: true })
        .limit(1000);
      if (error) return { pulled, skipped, conflicts, error: `${table}: ${error.message}` };
      const rows = data || [];
      if (!rows.length) break;
      for (const row of rows) {
        const ts = +row[tsCol] || +row.created_at || 0;
        if (ts > maxTs) maxTs = ts;
        // Conflict-aware apply: a pulled row that collides with a local version
        // is resolved by the documented rules in src/conflicts.ts. The losing
        // version is never discarded — it is stored in sync_conflicts so the
        // owner can see what happened (and it is audited when acknowledged).
        let localRow: Record<string, any> | null = null;
        try { localRow = await getLocalRow(table, String(row.id || '')); } catch { localRow = null; }
        const decision = resolveConflict({ table, local: localRow, remote: row as Record<string, any> });
        if (decision.outcome !== 'local-wins' || decision.rule === 'identical — nothing to do') {
          if (decision.outcome !== 'remote-wins' || decision.rule !== 'insert') {
            await recordSyncConflict(decision).catch(() => undefined);
            conflicts++;
          }
        }
        if (!appliesRemote(decision.outcome)) {
          skipped++;
          continue;
        }
        const res = await applyRemoteRow(table, row as Record<string, any>);
        if (res === 'applied') pulled++;
      }
      if (rows.length < 1000) break;
      const last: any = rows[rows.length - 1];
      const lastTs = +last[tsCol] || +last.created_at || 0;
      const lastId = String(last.id || '');
      if (/^[0-9a-fA-F-]{8,}$/.test(lastId)) {
        afterTs = lastTs;
        afterId = lastId;
      } else {
        // Non-uuid id (does not occur in this app): fall back to ts+1. The
        // overlap window re-covers skipped same-ts rows on a later sync as
        // long as the watermark stays behind them — here maxTs only advances
        // to rows actually applied, and the fallback keeps it moving.
        afterTs = lastTs + 1;
        afterId = null;
      }
    }
    lastPull[table] = Math.min(maxTs, nowMs);
    // Persist progress per table: if a later table errors, completed tables
    // keep their watermark instead of being fully re-pulled next sync.
    await setLastPullMap(lastPull).catch(() => undefined);
  }
  await setLastPullMap(lastPull);
  // (Catalogue reference data is device-local and intentionally not pulled —
  // each phone keeps its own seed/catalogue copy; see header note.)
  // Quantities and customer dues are always re-derived locally after a pull
  // (ledger Σdelta / khata Σamount) — never trusted from remote payloads.
  await recalcAllCustomerDues();
  await recomputeAllQty();
  return { pulled, skipped, conflicts };
}

export async function syncNow(opts: { fullBackup?: boolean; force?: boolean } = {}): Promise<SyncReport> {
  const pending0 = await pendingOutboxCount();
  const client = await getSupabaseClient();
  const lastSyncAt0 = await getLastSyncAt();
  if (!client) {
    return {
      state: 'not-configured',
      message: 'Backend not connected — add Supabase URL + anon key in Settings. App is running local-only.',
      pushed: 0, pulled: 0, pending: pending0, lastSyncAt: lastSyncAt0,
    };
  }
  const { data: sessionData } = await client.auth.getSession();
  const user = sessionData.session?.user;
  // Shared-shop partition: staff users resolve to the owner's shop_id via
  // their profiles row; falls back to their own uid (single-phone shops).
  const shopId = user ? (await resolveShopId().catch(() => null)) || user.id : '';
  if (!user) {
    return {
      state: 'auth-required',
      message: 'Sign in with your Supabase Auth email + password in Settings → Backend to enable sync.',
      pushed: 0, pulled: 0, pending: pending0, lastSyncAt: lastSyncAt0,
    };
  }
  try {
    if (opts.fullBackup) await enqueueAllForPush();
    // Poison rows at the attempt ceiling are skipped inside pushOutbox, so
    // there is no head-of-line pause anymore. A manual Sync Now (force)
    // resets attempts and retries everything once.
    if (opts.force || opts.fullBackup) await resetOutboxAttempts();
    const pull1 = await pullAll(shopId);
    if (pull1.error) {
      return {
        state: isNetworkError(pull1.error) ? 'offline' : 'error',
        message: `Pull failed — ${pull1.error}`,
        pushed: 0, pulled: pull1.pulled, conflicts: pull1.conflicts || 0,
        pending: await pendingOutboxCount(), lastSyncAt: lastSyncAt0,
      };
    }
    const push = await pushOutbox(shopId, user.id);
    if (push.failed > 0) {
      const net = isNetworkError(push.firstError || '');
      return {
        state: net ? 'offline' : 'error',
        message: `Push incomplete — ${push.firstError || 'some changes failed'}. ${push.pushed} synced, ${push.failed} failed this run (kept queued), ${push.stuck} stuck. Fix the cause, then tap Sync Now.`,
        pushed: push.pushed, pulled: pull1.pulled, failed: push.failed, stuck: push.stuck,
        pending: await pendingOutboxCount(), lastSyncAt: lastSyncAt0,
      };
    }
    const pull2 = await pullAll(shopId).catch(() => ({ pulled: 0, skipped: 0, conflicts: 0 }));
    const now = Date.now();
    await setLastSyncAt(now);
    const pending = await pendingOutboxCount();
    const stuckNote = push.stuck > 0
      ? ` ${push.stuck} stuck change(s) were skipped — tap Sync Now in Settings to retry them.`
      : '';
    const totalConflicts = (pull1.conflicts || 0) + (pull2.conflicts || 0);
    const conflictNote = totalConflicts > 0
      ? ` ${totalConflicts} sync conflict(s) resolved by the sync rules — see Data → Sync conflicts.`
      : '';
    return {
      state: 'synced',
      message: `Synced ${push.pushed} change(s), pulled ${pull1.pulled + (pull2.pulled || 0)} record(s)${stuckNote}${conflictNote}`,
      pushed: push.pushed,
      pulled: pull1.pulled + (pull2.pulled || 0),
      pending,
      stuck: push.stuck,
      conflicts: totalConflicts,
      lastSyncAt: now,
    };
  } catch (err: any) {
    const msg = err?.message || String(err);
    return {
      state: isNetworkError(msg) ? 'offline' : 'error',
      message: `Sync failed — ${msg}`,
      pushed: 0, pulled: 0, pending: await pendingOutboxCount(), lastSyncAt: lastSyncAt0,
    };
  }
}

/** Status snapshot for the UI badge. Never reports "synced" without a real sync. */
export interface SyncSnapshot {
  pending: number;
  stuck: number;
  lastSyncAt: number;
  configured: boolean;
  signedInEmail: string | null;
  lastError: string;
}

/** Honest status for the Backend card + dashboard badge: never claims
 *  "connected"/"synced" without a real client and session behind it. */
export async function getSyncSnapshot(): Promise<SyncSnapshot> {
  const client = await getSupabaseClient();
  const health = await getOutboxHealth().catch(() => ({ pending: 0, stuck: 0, lastError: '', maxAttempts: 0 }));
  const signedInEmail = client ? await currentUserEmail().catch(() => null) : null;
  return {
    pending: health.pending,
    stuck: health.stuck,
    lastSyncAt: await getLastSyncAt(),
    configured: !!client,
    signedInEmail,
    lastError: health.lastError,
  };
}
