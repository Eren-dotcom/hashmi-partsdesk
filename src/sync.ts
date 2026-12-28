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

import {
  applyRemoteRow,
  bumpOutbox,
  dedupeCatalogLocal,
  getSetting,
  setSetting,
  deleteOutbox,
  enqueueAllForPush,
  getLastPullMap,
  getLastSyncAt,
  listOutbox,
  pendingOutboxCount,
  recomputeAllQty,
  recalcAllCustomerDues,
  resetOutboxAttempts,
  setLastPullMap,
  setLastSyncAt,
} from './db';
import { getSupabaseClient, resolveShopId, uploadPhotoToStorage } from './supabase';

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
}

const PULL_ORDER = [
  'suppliers', 'customers', 'items', 'part_catalog', 'stock_ledger',
  'purchase_orders', 'po_lines', 'supplier_invoices',
  'invoices', 'invoice_lines', 'khata_entries',
  'returns', 'locations', 'stock_transfers', 'daily_closings', 'supplier_payments',
];

// Tables whose row clock is created_at (no updated_at column).
const CREATED_AT_TABLES = new Set(['stock_ledger', 'khata_entries', 'invoice_lines', 'supplier_invoices', 'returns', 'stock_transfers', 'daily_closings']); // locations uses updated_at (tombstones)

function isNetworkError(msg: string): boolean {
  return /network|fetch|internet|connection|timeout|timed out|failed to fetch|econn/i.test(msg);
}

async function pushOutbox(shopId: string, userId: string): Promise<{ pushed: number; error?: string }> {
  const client = await getSupabaseClient();
  if (!client) return { pushed: 0, error: 'Backend not connected' };
  const entries = await listOutbox(1000);
  const catalogEnabled = (await getSetting('catalog_sync_enabled', '1').catch(() => '1')) !== '0';
  let pushed = 0;
  for (const e of entries) {
    if (e.tableName === 'part_catalog' && !catalogEnabled) continue; // toggle off: leave pending
    if (!(client as any).from(e.tableName)) continue;
    let payload: Record<string, any> = {};
    try { payload = JSON.parse(e.payload || '{}'); } catch { payload = {}; }
    // Every row lands in the shared shop partition (owner's shop_id).
    if ('shop_id' in payload || e.tableName !== 'settings') payload.shop_id = shopId;
    if (e.tableName === 'items') {
      // Quantity travels ONLY as stock_ledger rows — never as a qty overwrite.
      delete payload.qty;
    }
    const { error } = e.op === 'delete'
      ? await client.from(e.tableName).delete().eq('id', e.recordId)
      : await client.from(e.tableName).upsert(payload, { onConflict: 'id' });
    if (error) {
      await bumpOutbox(e.id, error.message);
      return { pushed, error: error.message };
    }
    // Best-effort photo mirror to Storage (rows already synced honestly above;
    // a photo failure never blocks or fakes the row sync, and the local file
    // always remains on the phone).
    const photoUri = String(payload.photo_uri || '');
    if (
      e.op === 'upsert' &&
      (e.tableName === 'items' || e.tableName === 'invoices') &&
      photoUri.startsWith('file://')
    ) {
      try {
        const bucket = e.tableName === 'items' ? 'part-photos' : 'invoice-photos';
        await uploadPhotoToStorage(bucket, `${userId}/${e.tableName}/${e.recordId}.jpg`, photoUri);
      } catch { /* local photo remains the source of truth */ }
    }
    await deleteOutbox([e.id]);
    pushed++;
  }
  return { pushed };
}

async function pullAll(shopId: string): Promise<{ pulled: number; error?: string }> {
  const client = await getSupabaseClient();
  if (!client) return { pulled: 0, error: 'Backend not connected' };
  const lastPull = await getLastPullMap();
  const catalogEnabled = (await getSetting('catalog_sync_enabled', '1').catch(() => '1')) !== '0';
  let pulled = 0;
  for (const table of PULL_ORDER) {
    if (table === 'part_catalog' && !catalogEnabled) continue;
    const tsCol = CREATED_AT_TABLES.has(table) ? 'created_at' : 'updated_at';
    const since = lastPull[table] || 0;
    let query = client.from(table).select('*').order(tsCol, { ascending: true }).limit(1000);
    if (since > 0) query = query.gt(tsCol, since);
    query = query.eq('shop_id', shopId);
    const { data, error } = await query;
    if (error) return { pulled, error: `${table}: ${error.message}` };
    let maxTs = since;
    for (const row of data || []) {
      const ts = +row[tsCol] || +row.created_at || 0;
      if (ts > maxTs) maxTs = ts;
      const res = await applyRemoteRow(table, row as Record<string, any>);
      if (res === 'applied') pulled++;
    }
    lastPull[table] = maxTs;
  }
  await setLastPullMap(lastPull);
  // Catalog rows created independently on both phones converge by normalized
  // code/OEM/SKU here (newest wins, blanks filled) — see dedupeCatalogLocal.
  if (catalogEnabled) await dedupeCatalogLocal().catch(() => 0);
  // Quantities and customer dues are always re-derived locally after a pull
  // (ledger Σdelta / khata Σamount) — never trusted from remote payloads.
  await recalcAllCustomerDues();
  await recomputeAllQty();
  return { pulled };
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
    // Retry backoff: after repeated push failures the automatic path pauses
    // instead of hammering the server; a manual Sync Now (force) retries.
    if (!opts.force && !opts.fullBackup) {
      const head = await listOutbox(1);
      if (head.length && head[0].attempts >= 4) {
        return {
          state: 'error',
          message: `Sync paused after repeated failures (${head[0].lastError || 'network'}). Tap Sync Now in Settings to force a retry.`,
          pushed: 0, pulled: 0, pending: pending0, lastSyncAt: lastSyncAt0,
        };
      }
    }
    if (opts.force || opts.fullBackup) await resetOutboxAttempts();
    const pull1 = await pullAll(shopId);
    if (pull1.error) {
      return {
        state: isNetworkError(pull1.error) ? 'offline' : 'error',
        message: `Pull failed — ${pull1.error}`,
        pushed: 0, pulled: pull1.pulled, pending: await pendingOutboxCount(), lastSyncAt: lastSyncAt0,
      };
    }
    const push = await pushOutbox(shopId, user.id);
    if (push.error) {
      return {
        state: isNetworkError(push.error) ? 'offline' : 'error',
        message: `Push failed — ${push.error}`,
        pushed: push.pushed, pulled: pull1.pulled, pending: await pendingOutboxCount(), lastSyncAt: lastSyncAt0,
      };
    }
    const pull2 = await pullAll(shopId).catch(() => ({ pulled: 0 }));
    const now = Date.now();
    await setLastSyncAt(now);
    if ((await getSetting('catalog_sync_enabled', '1').catch(() => '1')) !== '0') {
      await setSetting('catalog_last_sync_at', String(now)).catch(() => undefined);
    }
    const pending = await pendingOutboxCount();
    return {
      state: 'synced',
      message: `Synced ${push.pushed} change(s), pulled ${pull1.pulled + (pull2.pulled || 0)} record(s)`,
      pushed: push.pushed,
      pulled: pull1.pulled + (pull2.pulled || 0),
      pending,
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
export async function getSyncSnapshot(): Promise<{ pending: number; lastSyncAt: number; configured: boolean }> {
  const client = await getSupabaseClient();
  return {
    pending: await pendingOutboxCount(),
    lastSyncAt: await getLastSyncAt(),
    configured: !!client,
  };
}
