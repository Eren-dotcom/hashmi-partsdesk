// ── Supabase setup: live glue (v1.2.5) ───────────────────────────────────────
// The impure half of "make Supabase easy": talks to the client, measures how
// long each check takes, and returns results already shaped as the plain-English
// steps the wizard shows. Every function resolves (never throws) so a bad
// network or a half-built project can never crash a screen.

import {
  getSupabaseClient, getSupabaseConfig, bootstrapProfile, currentUserEmail, resolveShopId,
} from './supabase';
import { getShopSettings } from './db';
import {
  explainErrorForOwner, profilePlan, validateAnonKey, validateProjectUrl,
  type ErrorFix, type ProbeStep, type ProfilePlan, type StaffRole,
} from './supabaseSetup';

export interface ProbeResult {
  steps: ProbeStep[];
  url: string;
  keyOk: boolean;
  signedInAs: string | null;
  shopName: string;
  role: string;
  error?: string;
}

function step(id: ProbeStep['id'], label: string, ok: boolean, ms: number, plain: string): ProbeStep {
  return { id, label, ok, ms: Math.max(0, Math.round(ms)), plain };
}

/** Tables the app writes to; a project without them is not "set up yet". */
export const REQUIRED_TABLES = ['items', 'settings', 'profiles'] as const;

/**
 * ONE tap → ordered checks: address → project answers → shop tables exist →
 * account signed in → shop profile ready. Each step reports plain English and
 * its own timing; the first failure short-circuits the rest (they are printed
 * as "not checked" rather than pretending).
 */
export async function probeConnection(): Promise<ProbeResult> {
  const steps: ProbeStep[] = [];
  const out: ProbeResult = { steps, url: '', keyOk: false, signedInAs: null, shopName: '', role: '' };
  let t = Date.now();

  // 1. Address / key format (instant, but shown so the list reads top-down).
  try {
    const cfg = await getSupabaseConfig();
    out.url = cfg.url;
    const urlCheck = validateProjectUrl(cfg.url);
    const keyCheck = validateAnonKey(cfg.anonKey);
    out.keyOk = cfg.configured && keyCheck.ok;
    const ok = cfg.configured && urlCheck.ok && keyCheck.ok;
    steps.push(step('address', 'Address looks right', ok, Date.now() - t,
      ok ? 'Project URL and anon key look like a real project.' : (urlCheck.error || keyCheck.error || 'No project URL / key saved yet.')));
    if (!ok) return { ...out, error: urlCheck.error || keyCheck.error };
  } catch (e: any) {
    steps.push(step('address', 'Address looks right', false, Date.now() - t, 'Could not read the saved project details.'));
    return { ...out, error: e?.message || 'read failed' };
  }

  // 2. Reachability: a bounded read against a table every install has.
  t = Date.now();
  let client = null as Awaited<ReturnType<typeof getSupabaseClient>>;
  try {
    client = await getSupabaseClient();
    if (!client) throw new Error('no client');
    const { error } = await client.from('settings').select('key').limit(1);
    if (error && /does not exist|schema cache|PGRST20|42P01/i.test(error.message)) {
      steps.push(step('reach', 'Project answers', true, Date.now() - t, 'The project answered (its shop tables are not set up yet).'));
      steps.push(step('tables', 'Shop tables exist', false, Date.now() - t, 'Shop tables are missing — the setup steps will fix that.'));
      return { ...out, error: error.message };
    }
    const ok = !error;
    steps.push(step('reach', 'Project answers', ok, Date.now() - t,
      ok ? 'The project answered.' : 'The project did not answer — usually internet, or a wrong URL.'));
    if (!ok) return { ...out, error: error?.message };
  } catch (e: any) {
    steps.push(step('reach', 'Project answers', false, Date.now() - t, 'Could not reach the project — check internet and the URL.'));
    return { ...out, error: e?.message || 'network' };
  }

  // 3. Shop tables (bounded probes, one per table).
  t = Date.now();
  const missing: string[] = [];
  for (const table of REQUIRED_TABLES) {
    try {
      const { error } = await (client as any).from(table).select('*').limit(1);
      if (error && /does not exist|schema cache|PGRST20|42P01/i.test(error.message)) missing.push(table);
    } catch { missing.push(table); }
  }
  steps.push(step('tables', 'Shop tables exist', missing.length === 0, Date.now() - t,
    missing.length === 0 ? 'All shop tables are in place.' : `Missing: ${missing.join(', ')} — run the setup steps (they are one copy-paste).`));
  if (missing.length) return { ...out, error: `missing tables: ${missing.join(', ')}` };

  // 4. Signed in?
  t = Date.now();
  try {
    const { data } = await (client as any).auth.getSession();
    const email = data?.session?.user?.email || null;
    out.signedInAs = email;
    steps.push(step('login', 'Your account is signed in', !!email, Date.now() - t,
      email ? `Signed in as ${email}.` : 'Connected, but not signed in yet — sign in to start syncing.'));
  } catch {
    steps.push(step('login', 'Your account is signed in', false, Date.now() - t, 'Connected, but not signed in yet.'));
  }

  // 5. Shop profile ready (best effort — creation happens on sign-in).
  t = Date.now();
  try {
    const shopId = await resolveShopId();
    if (shopId) {
      const { data: profile } = await (client as any).from('profiles').select('shop_id, role, display_name').eq('id', shopId).maybeSingle();
      out.shopName = String(profile?.display_name || '');
      out.role = String(profile?.role || '');
      const ok = !!shopId;
      steps.push(step('shop', 'Shop profile is ready', ok, Date.now() - t,
        ok ? `Shop profile ready${out.shopName ? ` (${out.shopName})` : ''}.` : 'Shop profile not found yet.'));
    } else {
      steps.push(step('shop', 'Shop profile is ready', false, Date.now() - t, 'Sign in first — the shop profile is created automatically after that.'));
    }
  } catch {
    steps.push(step('shop', 'Shop profile is ready', false, Date.now() - t, 'Could not read the shop profile.'));
  }

  return out;
}

export interface EnsureProfileResult {
  ok: boolean;
  shopId: string;
  shopName: string;
  role: string;
  plan?: ProfilePlan;
  error?: string;
  fix?: ErrorFix;
}

/**
 * After a sign-in: make the shop profile exist exactly once (from the local shop
 * settings), or reuse/link the one that is already there. Re-login is a no-op —
 * it can never create a second profile or a second shop.
 */
export async function ensureShopProfileFromLocal(): Promise<EnsureProfileResult> {
  const client = await getSupabaseClient().catch(() => null);
  if (!client) {
    return { ok: false, shopId: '', shopName: '', role: '', error: 'Not connected yet', fix: explainErrorForOwner('no api key') };
  }
  try {
    const { data } = await client.auth.getSession();
    const user = data?.session?.user;
    if (!user) return { ok: false, shopId: '', shopName: '', role: '', error: 'Not signed in yet', fix: explainErrorForOwner('not signed in') };

    const settings = await getShopSettings().catch(() => null);
    const localName = (settings?.shopName || '').trim();

    const { data: existing } = await client.from('profiles').select('id, shop_id, role, display_name').eq('id', user.id).maybeSingle();
    const plan = profilePlan({ userId: user.id, localShopName: localName, existing: existing || null });

    if (plan.action === 'create') {
      const boot = await bootstrapProfile(client, user, plan.displayName);
      if (!boot.ok) {
        return { ok: false, shopId: '', shopName: '', role: '', plan, error: boot.error, fix: explainErrorForOwner(boot.error) };
      }
    }

    const shopId = plan.shopId;
    const { data: ownerRow } = await client.from('profiles').select('display_name, role').eq('id', shopId).maybeSingle();
    const shopName = String(ownerRow?.display_name || plan.displayName || localName || '');
    const role = plan.action === 'create' ? 'owner' : String(existing?.role || (plan.shopId === user.id ? 'owner' : 'staff'));
    return { ok: true, shopId, shopName, role, plan };
  } catch (e: any) {
    const msg = e?.message || String(e);
    return { ok: false, shopId: '', shopName: '', role: '', error: msg, fix: explainErrorForOwner(msg) };
  }
}

/** Email + password reset (used by "Forgot password"). */
export async function sendPasswordResetEmail(email: string): Promise<{ ok: boolean; plain: string; details?: string }> {
  const clean = (email || '').trim();
  if (!clean || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(clean)) {
    return { ok: false, plain: 'Type the email you signed up with first.' };
  }
  const client = await getSupabaseClient().catch(() => null);
  if (!client) return { ok: false, plain: 'Connect your project first (step 1).' };
  try {
    const { error } = await client.auth.resetPasswordForEmail(clean);
    if (error) return { ok: false, plain: explainErrorForOwner(error.message).plain, details: error.message };
    return { ok: true, plain: `Sent — open the email sent to ${clean} and follow the link, then come back and sign in.` };
  } catch (e: any) {
    return { ok: false, plain: explainErrorForOwner(e?.message).plain, details: e?.message };
  }
}

/** Re-send the "confirm your email" message. */
export async function resendConfirmationEmail(email: string): Promise<{ ok: boolean; plain: string }> {
  const clean = (email || '').trim();
  const client = await getSupabaseClient().catch(() => null);
  if (!client) return { ok: false, plain: 'Connect your project first (step 1).' };
  if (!clean) return { ok: false, plain: 'Type your email first.' };
  try {
    const { error } = await (client as any).auth.resend({ type: 'signup', email: clean });
    if (error) return { ok: false, plain: explainErrorForOwner(error.message).plain };
    return { ok: true, plain: `Sent again to ${clean} — tap the link in that email, then sign in.` };
  } catch (e: any) {
    return { ok: false, plain: explainErrorForOwner(e?.message).plain };
  }
}

// ── Staff linking ───────────────────────────────────────────────────────────

export interface InviteResult {
  ok: boolean;
  code: string;
  shopName: string;
  plain: string;
  details?: string;
}

/**
 * Owner: create a short invite code in the cloud. The code itself is generated
 * on the phone (typed-friendly, with a check character) and registered against
 * this shop, so the joining phone never needs the shop id.
 */
export async function createShopInvite(code: string, shopName: string, role: StaffRole): Promise<InviteResult> {
  const client = await getSupabaseClient().catch(() => null);
  if (!client) return { ok: false, code: '', shopName, plain: 'Connect your project first (step 1).' };
  try {
    const { data } = await client.auth.getSession();
    const user = data?.session?.user;
    if (!user) return { ok: false, code: '', shopName, plain: 'Sign in first, then create the code.' };
    const { error } = await client.from('shop_invites').upsert({
      code: code.toUpperCase(),
      shop_id: user.id,
      shop_name: shopName || '',
      role: role === 'manager' ? 'manager' : 'staff',
      created_at: Date.now(),
      created_by: user.id,
      revoked: false,
    }, { onConflict: 'code' });
    if (error) {
      const fx = explainErrorForOwner(error.message);
      return { ok: false, code: '', shopName, plain: fx.plain, details: error.message };
    }
    return { ok: true, code: code.toUpperCase(), shopName, plain: 'Code created — share it with your staff member.' };
  } catch (e: any) {
    const fx = explainErrorForOwner(e?.message);
    return { ok: false, code: '', shopName, plain: fx.plain, details: e?.message };
  }
}

export interface InviteLookup {
  ok: boolean;
  shopName: string;
  role: string;
  plain: string;
  details?: string;
}

/** Staff: look the code up so the app can show “Join <shop>?” before joining. */
export async function lookupInvite(code: string): Promise<InviteLookup> {
  const client = await getSupabaseClient().catch(() => null);
  if (!client) return { ok: false, shopName: '', role: '', plain: 'Connect your project first (step 1).' };
  try {
    const { data, error } = await client.rpc('lookup_shop_invite', { p_code: code });
    if (error) {
      const fx = explainErrorForOwner(error.message);
      return { ok: false, shopName: '', role: '', plain: fx.plain, details: error.message };
    }
    const row = Array.isArray(data) ? data[0] : data;
    if (!row) return { ok: false, shopName: '', role: '', plain: 'That code was not recognised. Ask the owner to send a fresh one.' };
    return { ok: true, shopName: String(row.shop_name || ''), role: String(row.role || 'staff'), plain: 'Code found.' };
  } catch (e: any) {
    const fx = explainErrorForOwner(e?.message);
    return { ok: false, shopName: '', role: '', plain: fx.plain, details: e?.message };
  }
}

/** Staff: redeem the code (links this account to the shop, idempotent). */
export async function redeemInvite(code: string): Promise<{ ok: boolean; shopName: string; role: string; plain: string; details?: string }> {
  const client = await getSupabaseClient().catch(() => null);
  if (!client) return { ok: false, shopName: '', role: '', plain: 'Connect your project first (step 1).' };
  try {
    const { data, error } = await client.rpc('redeem_shop_invite', { p_code: code });
    if (error) {
      const msg = String(error.message || '');
      if (/already_an_owner/.test(msg)) return { ok: false, shopName: '', role: '', plain: 'This phone already runs its own shop, so it cannot join another one. Sign in with a staff account instead.' };
      if (/invite_not_found/.test(msg)) return { ok: false, shopName: '', role: '', plain: 'That code is no longer valid — ask the owner for a new one.' };
      const fx = explainErrorForOwner(msg);
      return { ok: false, shopName: '', role: '', plain: fx.plain, details: msg };
    }
    const row = Array.isArray(data) ? data[0] : data;
    return {
      ok: true,
      shopName: String(row?.shop_name || ''),
      role: String(row?.role || 'staff'),
      plain: `Joined${row?.shop_name ? ` “${row.shop_name}”` : ''} — syncing will start automatically.`,
    };
  } catch (e: any) {
    const fx = explainErrorForOwner(e?.message);
    return { ok: false, shopName: '', role: '', plain: fx.plain, details: e?.message };
  }
}

export interface LinkedStaff {
  id: string;
  name: string;
  role: string;
}

export async function listLinkedStaff(): Promise<{ ok: boolean; staff: LinkedStaff[]; plain: string }> {
  const client = await getSupabaseClient().catch(() => null);
  if (!client) return { ok: false, staff: [], plain: 'Not connected yet.' };
  try {
    const { data, error } = await client.rpc('list_shop_staff');
    if (error) {
      const fx = explainErrorForOwner(error.message);
      return { ok: false, staff: [], plain: fx.plain };
    }
    const staff = (Array.isArray(data) ? data : []).map((r: any) => ({
      id: String(r.id || ''),
      name: String(r.display_name || r.id || ''),
      role: String(r.role || 'staff'),
    })).filter((s: LinkedStaff) => !!s.id);
    return { ok: true, staff, plain: staff.length ? `${staff.length} linked` : 'No staff linked yet.' };
  } catch (e: any) {
    return { ok: false, staff: [], plain: explainErrorForOwner(e?.message).plain };
  }
}

export async function removeLinkedStaff(userId: string): Promise<{ ok: boolean; plain: string }> {
  const client = await getSupabaseClient().catch(() => null);
  if (!client) return { ok: false, plain: 'Not connected yet.' };
  try {
    const { data, error } = await client.rpc('remove_shop_staff', { p_user: userId });
    if (error) return { ok: false, plain: explainErrorForOwner(error.message).plain };
    return { ok: !!data, plain: data ? 'Removed — that phone can no longer sync this shop.' : 'That person was not linked to this shop.' };
  } catch (e: any) {
    return { ok: false, plain: explainErrorForOwner(e?.message).plain };
  }
}

/** Owner-facing invite share text (no shop id, no key — safe to send). */
export function inviteShareText(shopName: string, code: string, roleLabelText: string): string {
  return [
    `Join “${shopName || 'my shop'}” on Hashmi`,
    `1) Install Hashmi and open it`,
    `2) Settings → Set up cloud backup → step 3 → “Join a shop”`,
    `3) Enter code: ${code}`,
    `Your role: ${roleLabelText}`,
  ].join('\n');
}

export { currentUserEmail };
