// ── Supabase client ────────────────────────────────────────────────────────────
// Config resolution order:
//   1. Settings screen values stored in the local DB (supabase_url / key)
//   2. EXPO_PUBLIC_SUPABASE_URL / EXPO_PUBLIC_SUPABASE_ANON_KEY env (EAS secrets)
//   3. app.json extra placeholders — shipped as "TODO-FILL-…" and treated as
//      NOT configured. The app then runs 100% local-only and says so honestly;
//      it never pretends to sync.

import 'react-native-url-polyfill/auto';
import { AppState } from 'react-native';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import Constants from 'expo-constants';
import { getSetting, getShopSettings, setSetting } from './db';

export interface SupabaseConfig {
  url: string;
  anonKey: string;
  configured: boolean;
  source: 'settings' | 'env' | 'app.json' | 'none';
}

function looksConfigured(url: string, key: string): boolean {
  const u = url.trim();
  // Any https host (supabase.co, custom domain) or local dev Supabase.
  const urlOk = /^https:\/\/[^/\s]+\/?$/.test(u) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/?$/.test(u);
  return (
    urlOk &&
    key.trim().length >= 20 &&
    !key.includes('TODO-FILL') &&
    !u.includes('TODO-FILL')
  );
}

export async function getSupabaseConfig(): Promise<SupabaseConfig> {
  const settings = await getShopSettings().catch(() => null);
  const sUrl = (settings?.supabaseUrl || '').trim();
  const sKey = (settings?.supabaseAnonKey || '').trim();
  if (looksConfigured(sUrl, sKey)) return { url: sUrl, anonKey: sKey, configured: true, source: 'settings' };

  const envUrl = (process.env.EXPO_PUBLIC_SUPABASE_URL || '').trim();
  const envKey = (process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY || '').trim();
  if (looksConfigured(envUrl, envKey)) return { url: envUrl, anonKey: envKey, configured: true, source: 'env' };

  const extra: any = Constants.expoConfig?.extra || {};
  const cUrl = String(extra.supabaseUrl || '').trim();
  const cKey = String(extra.supabaseAnonKey || '').trim();
  if (looksConfigured(cUrl, cKey)) return { url: cUrl, anonKey: cKey, configured: true, source: 'app.json' };

  return { url: '', anonKey: '', configured: false, source: 'none' };
}

// Persist the Supabase Auth session in the local SQLite settings table.
// (SecureStore was tried first: on real devices its writes can silently
// fail / hit size limits, losing the session and stranding sync in
// "auth-required" with no explanation. SQLite settings are unbounded,
// transactional and already proven by every other app flow.)
const authStorage = {
  getItem: async (k: string) => {
    try { const v = await getSetting(`auth:${k}`, ''); return v || null; } catch { return null; }
  },
  setItem: async (k: string, v: string) => {
    try { await setSetting(`auth:${k}`, v); } catch { /* session still lives in memory for this run */ }
  },
  removeItem: async (k: string) => {
    try { await setSetting(`auth:${k}`, ''); } catch { /* noop */ }
  },
};

let cached: { key: string; client: SupabaseClient } | null = null;

export async function getSupabaseClient(): Promise<SupabaseClient | null> {
  const cfg = await getSupabaseConfig();
  if (!cfg.configured) return null;
  // Full-key hash: publishable keys all start "sb_publi", so the first 8
  // chars collide across DIFFERENT keys — correcting a mistyped key (same
  // URL) must build a fresh client, not reuse the stale one.
  let kh = 0;
  for (let i = 0; i < cfg.anonKey.length; i++) kh = ((kh * 31) + cfg.anonKey.charCodeAt(i)) | 0;
  const cacheKey = `${cfg.url}::${cfg.anonKey.length}:${kh}`;
  if (cached && cached.key === cacheKey) return cached.client;
  const client = createClient(cfg.url.replace(/\/$/, ''), cfg.anonKey, {
    auth: {
      storage: authStorage,
      autoRefreshToken: true,
      persistSession: true,
      detectSessionInUrl: false,
    },
  });
  // React Native requirement: pause token auto-refresh while backgrounded and
  // resume (refreshing if needed) on foreground, or sessions silently expire.
  AppState.addEventListener('change', (state) => {
    if (state === 'active') void client.auth.startAutoRefresh();
    else void client.auth.stopAutoRefresh();
  });
  cached = { key: cacheKey, client };
  return client;
}

function friendlyAuthError(msg: string): string {
  if (/not confirmed/i.test(msg)) {
    return 'Email not confirmed yet. Confirm it from the email Supabase sent, or create the user in the Supabase dashboard with “Auto confirm user” (see BACKEND-SETUP.md).';
  }
  if (/invalid login credentials/i.test(msg)) {
    return 'Invalid email or password. If this account was just created, check it exists in Supabase → Authentication → Users.';
  }
  return msg;
}

/**
 * First-signup shop bootstrap: guarantee the signed-in user's `profiles`
 * row exists (id = shop_id = own uid, role 'owner'). Idempotent — an
 * existing row (e.g. a staff mapping set in the dashboard, or a profile
 * created on the other phone) is left untouched. The profiles INSERT
 * policy (`shop_id = auth.uid()`) allows exactly this row, so no manual
 * SQL is needed for the first/only phone. Returns a visible error string
 * instead of failing silently when the backend rejects it.
 */
export async function bootstrapProfile(
  client: SupabaseClient,
  user: { id: string; email?: string | null },
  displayName?: string,
): Promise<{ ok: boolean; error?: string }> {
  try {
    const { data: existing } = await client.from('profiles').select('id, shop_id').eq('id', user.id).maybeSingle();
    if (existing) return { ok: true };
    const { error } = await client.from('profiles').upsert(
      {
        id: user.id,
        shop_id: user.id,
        role: 'owner',
        display_name: (displayName || user.email || '').slice(0, 80),
        created_at: Date.now(),
      },
      { onConflict: 'id', ignoreDuplicates: true },
    );
    if (error) return { ok: false, error: error.message };
    return { ok: true };
  } catch (e: any) {
    return { ok: false, error: e?.message || String(e) };
  }
}

export async function signIn(email: string, password: string): Promise<{ ok: boolean; error?: string; email?: string; profileError?: string }> {
  const client = await getSupabaseClient();
  if (!client) return { ok: false, error: 'Backend not connected — add Supabase URL + anon key first' };
  const { data, error } = await client.auth.signInWithPassword({ email: email.trim(), password });
  if (error) return { ok: false, error: friendlyAuthError(error.message) };
  // Self-heal accounts created in the dashboard before first sign-in here:
  // make sure a profiles row exists so shop resolution + staff joins work.
  const boot = data.user ? await bootstrapProfile(client, data.user) : { ok: true };
  return { ok: true, email: data.user?.email, profileError: boot.ok ? undefined : `Signed in, but your shop profile could not be created (${boot.error}). Sync may fail until it exists — run supabase/profiles-rls-fix.sql (BACKEND-SETUP.md).` };
}

/**
 * Creates a NEW shop-owner account. Works immediately when the dashboard has
 * “Confirm email” OFF (the setup BACKEND-SETUP.md recommends for a 2-phone
 * shop). With confirmation ON, Supabase emails a link first and this returns
 * needsConfirmation — the UI says so honestly instead of pretending success.
 * Staff accounts for an EXISTING shop should be created by the owner in the
 * dashboard + linked via profiles (see BACKEND-SETUP.md).
 */
export async function signUp(email: string, password: string): Promise<{ ok: boolean; needsConfirmation?: boolean; error?: string; email?: string; profileError?: string }> {
  const client = await getSupabaseClient();
  if (!client) return { ok: false, error: 'Backend not connected — add Supabase URL + anon key and tap Save first' };
  const { data, error } = await client.auth.signUp({ email: email.trim(), password });
  if (error) return { ok: false, error: friendlyAuthError(error.message) };
  if (!data.session) return { ok: true, needsConfirmation: true, email: data.user?.email || email.trim() };
  // Brand-new shop account: create the profiles row NOW (shop_id = own uid)
  // so this phone's shop partition exists from the first sync — no manual
  // SQL snippet required for the owner's first phone.
  const boot = data.user ? await bootstrapProfile(client, data.user) : { ok: true };
  return {
    ok: true,
    email: data.user?.email,
    profileError: boot.ok ? undefined : `Account created, but your shop profile could not be created (${boot.error}). Sync will fail until it exists — run supabase/profiles-rls-fix.sql once (BACKEND-SETUP.md step 3b).`,
  };
}

/**
 * The shop partition this signed-in user syncs to. The OWNER's shop_id is
 * their own auth uid; a STAFF user's profile row maps them to the owner's
 * shop_id (run once in the SQL editor — BACKEND-SETUP.md step 6). Falls back
 * to the user's own uid when no profile row exists (single-phone shops work
 * with zero SQL beyond schema.sql).
 */
export async function resolveShopId(): Promise<string | null> {
  const client = await getSupabaseClient();
  if (!client) return null;
  const { data } = await client.auth.getSession();
  const user = data.session?.user;
  if (!user) return null;
  try {
    const { data: profile } = await client.from('profiles').select('shop_id').eq('id', user.id).maybeSingle();
    const shopId = profile?.shop_id ? String(profile.shop_id) : '';
    if (shopId) return shopId;
    // No profile row yet (account made in the dashboard, or created before
    // the bootstrap existed): create the owner row now so the partition is
    // consistent everywhere. Failure falls through to own-uid below.
    await bootstrapProfile(client, user);
  } catch { /* profiles table missing (old schema) — fall through to own uid */ }
  return user.id;
}

export async function signOut(): Promise<void> {
  const client = await getSupabaseClient();
  if (!client) return;
  await client.auth.signOut().catch(() => undefined);
}

export async function currentUserEmail(): Promise<string | null> {
  const client = await getSupabaseClient();
  if (!client) return null;
  const { data } = await client.auth.getSession();
  return data.session?.user?.email ?? null;
}

/** Honest probe: real query against the settings table. */
export async function testConnection(): Promise<{ ok: boolean; error?: string }> {
  const client = await getSupabaseClient();
  if (!client) return { ok: false, error: 'Backend not connected' };
  const { error } = await client.from('settings').select('key').limit(1);
  if (error) return { ok: false, error: error.message };
  return { ok: true };
}

/** Uploads a photo to a Supabase Storage bucket (part-photos / invoice-photos). */
export async function uploadPhotoToStorage(bucket: string, path: string, uri: string): Promise<string> {
  const client = await getSupabaseClient();
  if (!client) throw new Error('Backend not connected');
  const res = await fetch(uri);
  const blob = await res.blob();
  const { error } = await client.storage.from(bucket).upload(path, blob, {
    upsert: true,
    contentType: blob.type || 'image/jpeg',
  });
  if (error) throw new Error(error.message);
  return path;
}
