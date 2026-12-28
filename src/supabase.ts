// ── Supabase client ────────────────────────────────────────────────────────────
// Config resolution order:
//   1. Settings screen values stored in the local DB (supabase_url / key)
//   2. EXPO_PUBLIC_SUPABASE_URL / EXPO_PUBLIC_SUPABASE_ANON_KEY env (EAS secrets)
//   3. app.json extra placeholders — shipped as "TODO-FILL-…" and treated as
//      NOT configured. The app then runs 100% local-only and says so honestly;
//      it never pretends to sync.

import 'react-native-url-polyfill/auto';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import Constants from 'expo-constants';
import * as SecureStore from 'expo-secure-store';
import { getShopSettings } from './db';

export interface SupabaseConfig {
  url: string;
  anonKey: string;
  configured: boolean;
  source: 'settings' | 'env' | 'app.json' | 'none';
}

function looksConfigured(url: string, key: string): boolean {
  return (
    /^https:\/\/.+\.supabase\.co\/?$/.test(url.trim()) &&
    key.trim().length >= 20 &&
    !key.includes('TODO-FILL') &&
    !url.includes('TODO-FILL')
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

// Persist the Supabase Auth session in SecureStore (no AsyncStorage dependency).
const authStorage = {
  getItem: async (k: string) => { try { return await SecureStore.getItemAsync(k); } catch { return null; } },
  setItem: async (k: string, v: string) => { try { await SecureStore.setItemAsync(k, v); } catch { /* full/locked keystore */ } },
  removeItem: async (k: string) => { try { await SecureStore.deleteItemAsync(k); } catch { /* noop */ } },
};

let cached: { key: string; client: SupabaseClient } | null = null;

export async function getSupabaseClient(): Promise<SupabaseClient | null> {
  const cfg = await getSupabaseConfig();
  if (!cfg.configured) return null;
  const cacheKey = cfg.url + '::' + cfg.anonKey.slice(0, 8);
  if (cached && cached.key === cacheKey) return cached.client;
  const client = createClient(cfg.url.replace(/\/$/, ''), cfg.anonKey, {
    auth: {
      storage: authStorage,
      autoRefreshToken: true,
      persistSession: true,
      detectSessionInUrl: false,
    },
  });
  cached = { key: cacheKey, client };
  return client;
}

export async function signIn(email: string, password: string): Promise<{ ok: boolean; error?: string; email?: string }> {
  const client = await getSupabaseClient();
  if (!client) return { ok: false, error: 'Backend not connected — add Supabase URL + anon key first' };
  const { data, error } = await client.auth.signInWithPassword({ email: email.trim(), password });
  if (error) return { ok: false, error: error.message };
  return { ok: true, email: data.user?.email };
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
