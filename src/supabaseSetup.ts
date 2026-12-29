// ── Supabase setup: pure logic (v1.2.5 "make it easy") ───────────────────────
// Everything a non-technical shop owner has to get right lives here as pure,
// unit-tested functions: what counts as a real project URL / publishable key,
// which values may be prefilled, the 4-step wizard state machine, plain-English
// status text, error → single Fix action mapping, staff invite codes,
// idempotent shop-profile planning and the auto-sync decision.
//
// No React, no network, no device APIs — so the rules can be proven by tests
// (and reviewed) without a phone or a live project.

// ── Values, placeholders and validation ──────────────────────────────────────

/** Strings that ship in the repo as "fill me in" — never a real project. */
const PLACEHOLDER_PATTERNS = [
  /TODO-?FILL/i,
  /YOUR-?PROJECT/i,
  /your-?project/i,
  /example\.(com|org)/i,
  /changeme/i,
  /placeholder/i,
  /xxxxx/i,
  /^<.*>$/,
];

export function isPlaceholderValue(value: string): boolean {
  const v = (value || '').trim();
  if (!v) return true;
  return PLACEHOLDER_PATTERNS.some((re) => re.test(v));
}

export interface UrlCheck {
  ok: boolean;
  value: string;
  error: string;
}

/**
 * A project URL must be `https://<something>` (a Supabase project or a custom
 * domain). Pasted dashboard URLs (`https://supabase.com/dashboard/project/…`)
 * are a very common mistake, so they get their own friendly message.
 */
export function validateProjectUrl(input: string): UrlCheck {
  const raw = (input || '').trim();
  if (!raw) return { ok: false, value: '', error: 'Paste your project URL first — it looks like https://yourproject.supabase.co' };
  if (isPlaceholderValue(raw)) {
    return { ok: false, value: raw, error: 'That is still the example text. Use your own project URL from Supabase → Project Settings → API.' };
  }
  if (/supabase\.com\/dashboard/i.test(raw)) {
    return { ok: false, value: raw, error: 'That is the dashboard link, not the project URL. Copy the one labelled “Project URL” (it ends in .supabase.co).' };
  }
  const httpLocal = /^http:\/\/(localhost|127\.0\.0\.1|10\.0\.2\.2)(:\d+)?\/?$/i.test(raw);
  const httpsHost = /^https:\/\/[a-z0-9][a-z0-9.-]*(\.[a-z]{2,})(:\d+)?\/?$/i.test(raw);
  if (!httpLocal && !httpsHost) {
    return { ok: false, value: raw, error: 'That does not look like a web address. It should start with https:// and have no spaces or paths.' };
  }
  return { ok: true, value: raw.replace(/\/+$/, ''), error: '' };
}

export interface KeyCheck {
  ok: boolean;
  value: string;
  error: string;
  /** True when the pasted value is a SECRET key — must never be stored. */
  secret: boolean;
}

function decodeJwtPayload(key: string): Record<string, unknown> | null {
  try {
    const parts = key.split('.');
    if (parts.length < 2) return null;
    const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
    // Hermes has no atob in every build; do it by hand (ASCII JSON only).
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
    let out = '';
    let buffer = 0;
    let bits = 0;
    for (const ch of padded) {
      if (ch === '=') break;
      const idx = chars.indexOf(ch);
      if (idx < 0) continue;
      buffer = (buffer << 6) | idx;
      bits += 6;
      if (bits >= 8) {
        bits -= 8;
        out += String.fromCharCode((buffer >> bits) & 0xff);
      }
    }
    const parsed = JSON.parse(out);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * Accepts ONLY a publishable / anon key. A service-role (secret) key pasted by
 * mistake is rejected loudly — it must never be stored in the app or shipped.
 */
export function validateAnonKey(input: string): KeyCheck {
  const raw = (input || '').trim();
  if (!raw) {
    return { ok: false, value: '', error: 'Paste the “anon public” or “publishable” key from Supabase → Project Settings → API.', secret: false };
  }
  if (isPlaceholderValue(raw) && !raw.startsWith('eyJ') && !/^sb_(publishable|anon)_/i.test(raw)) {
    return { ok: false, value: raw, error: 'That is still the example text — paste the real anon / publishable key.', secret: false };
  }
  if (/^sb_secret_/i.test(raw) || /service[_-]?role/i.test(raw)) {
    return { ok: false, value: '', error: 'That is a SECRET / service-role key. Never put it in the app — use the “anon public” or “publishable” key only.', secret: true };
  }
  const jwtPayload = raw.startsWith('eyJ') ? decodeJwtPayload(raw) : null;
  if (jwtPayload && String(jwtPayload.role || '') === 'service_role') {
    return { ok: false, value: '', error: 'That key belongs to the server (service_role). Use the anon public key instead — the secret one must stay private.', secret: true };
  }
  const publishable = /^sb_publishable_[A-Za-z0-9_-]{8,}$/.test(raw);
  const legacyAnonJwt = !!jwtPayload && (String(jwtPayload.role || '') === 'anon' || !!jwtPayload.iss);
  if (!publishable && !legacyAnonJwt && raw.length < 20) {
    return { ok: false, value: raw, error: 'That key looks too short to be real. Copy the whole key — it is one long line.', secret: false };
  }
  if (!publishable && !legacyAnonJwt) {
    return { ok: false, value: raw, error: 'That does not look like a Supabase anon key (it should be a long eyJ… token or start with sb_publishable_).', secret: false };
  }
  return { ok: true, value: raw, error: '', secret: false };
}

// ── Prefill ──────────────────────────────────────────────────────────────────

export interface PrefillSource {
  url?: string;
  key?: string;
}

export interface PrefillInput {
  saved?: PrefillSource | null;
  env?: PrefillSource | null;
  appExtra?: PrefillSource | null;
}

export interface PrefillResult {
  url: string;
  anonKey: string;
  source: 'saved' | 'env' | 'app.json' | 'none';
  usable: boolean;
  note: string;
}

/**
 * Prefill order: what the user already saved → EAS/env build values → app.json
 * extra. Placeholders (TODO-FILL / YOUR-PROJECT) are treated as EMPTY, never as
 * a real project: shipping a fake URL would fail confusingly on the phone.
 */
export function resolveSupabasePrefill(input: PrefillInput): PrefillResult {
  const candidates: Array<{ source: PrefillResult['source']; src: PrefillSource | null | undefined }> = [
    { source: 'saved', src: input.saved },
    { source: 'env', src: input.env },
    { source: 'app.json', src: input.appExtra },
  ];
  for (const { source, src } of candidates) {
    const url = (src?.url || '').trim();
    const key = (src?.key || '').trim();
    const urlCheck = validateProjectUrl(url);
    const keyCheck = validateAnonKey(key);
    if (urlCheck.ok && keyCheck.ok) {
      return { url: urlCheck.value, anonKey: keyCheck.value, source, usable: true, note: `Prefilled from ${source === 'app.json' ? 'the app build' : source}.` };
    }
  }
  return {
    url: '',
    anonKey: '',
    source: 'none',
    usable: false,
    note: 'No saved project yet — paste your Project URL and anon key (2 minutes, steps below).',
  };
}

// ── Wizard state machine ─────────────────────────────────────────────────────

export type SetupStepId = 'connect' | 'account' | 'profile' | 'sync';
export const SETUP_STEPS: Array<{ id: SetupStepId; title: string; blurb: string }> = [
  { id: 'connect', title: 'Connect', blurb: 'Paste your project URL + anon key, then test.' },
  { id: 'account', title: 'Sign in', blurb: 'Create your shop account, or sign in to an existing one.' },
  { id: 'profile', title: 'Shop profile', blurb: 'Your shop is created/linked automatically — or join a shop with a code.' },
  { id: 'sync', title: 'Sync', blurb: 'Backup runs by itself; watch the status here.' },
];

export interface SetupState {
  connected: boolean;
  signedIn: boolean;
  profileReady: boolean;
  lastSyncAt?: number;
}

export type StepStatus = 'done' | 'current' | 'todo';

export function stepStatus(state: SetupState): Record<SetupStepId, StepStatus> {
  const done: Record<SetupStepId, boolean> = {
    connect: !!state.connected,
    account: !!state.connected && !!state.signedIn,
    profile: !!state.connected && !!state.signedIn && !!state.profileReady,
    sync: !!state.connected && !!state.signedIn && !!state.profileReady && !!state.lastSyncAt,
  };
  const order: SetupStepId[] = ['connect', 'account', 'profile', 'sync'];
  const firstUndone = order.find((id) => !done[id]);
  const out = {} as Record<SetupStepId, StepStatus>;
  for (const id of order) out[id] = done[id] ? 'done' : id === firstUndone ? 'current' : 'todo';
  return out;
}

export function currentStep(state: SetupState): SetupStepId | 'done' {
  const status = stepStatus(state);
  const order: SetupStepId[] = ['connect', 'account', 'profile', 'sync'];
  const open = order.find((id) => status[id] === 'current');
  return open || 'done';
}

// ── One-tap test: ordered steps with plain English results ───────────────────

export interface ProbeStep {
  id: 'address' | 'reach' | 'tables' | 'login' | 'shop';
  label: string;
  ok: boolean;
  ms: number;
  plain: string;
}

export interface TestSummary {
  ok: boolean;
  headline: string;
  plain: string;
  totalMs: number;
  nextAction: string;
}

/** Summarise the step results into one sentence a shop owner understands. */
export function testSummary(steps: ProbeStep[]): TestSummary {
  const list = Array.isArray(steps) ? steps : [];
  const totalMs = list.reduce((s, x) => s + (Number(x.ms) || 0), 0);
  // 'login' and 'shop' are optional follow-ups, not connection failures: a
  // project that answers but has no signed-in user is “Connected”. Only the
  // address / reachability / tables checks can fail the test itself.
  const blocking = new Set<ProbeStep['id']>(['address', 'reach', 'tables']);
  const failed = list.find((s) => !s.ok && blocking.has(s.id));
  if (!list.length) {
    return { ok: false, headline: 'Nothing tested yet', plain: 'Tap “Test connection” to check your setup.', totalMs: 0, nextAction: 'retry-test' };
  }
  if (failed) {
    const map: Record<ProbeStep['id'], string> = {
      address: 're-enter-key',
      reach: 'check-internet',
      tables: 'run-sql',
      login: 'sign-in',
      shop: 'retry-test',
    };
    return { ok: false, headline: failed.plain, plain: failed.label, totalMs, nextAction: map[failed.id] || 'retry-test' };
  }
  const login = list.find((s) => s.id === 'login');
  return {
    ok: true,
    headline: login && login.ok ? 'Connected and signed in' : 'Connected',
    plain: login && login.ok
      ? `Your project answered every check in ${totalMs} ms. Sync can run.`
      : `Your project answered every check in ${totalMs} ms. Sign in next to start syncing.`,
    totalMs,
    nextAction: login && login.ok ? 'none' : 'sign-in',
  };
}

/** Step list shown while testing (labels are pre-written, no jargon). */
export const PROBE_LABELS: Record<ProbeStep['id'], string> = {
  address: 'Address looks right',
  reach: 'Project answers',
  tables: 'Shop tables exist',
  login: 'Your account is signed in',
  shop: 'Shop profile is ready',
};

// ── Plain-English status ─────────────────────────────────────────────────────

export interface StatusInput {
  configured: boolean;
  signedIn: boolean;
  online: boolean;
  pending: number;
  lastSyncAt: number;
  now: number;
  lastError?: string;
  syncing?: boolean;
}

export type StatusTone = 'off' | 'busy' | 'warn' | 'error' | 'ok';

export interface PlainStatus {
  key: 'not-connected' | 'connected-signed-out' | 'offline' | 'offline-pending' | 'syncing' | 'synced' | 'pending' | 'error';
  text: string;
  tone: StatusTone;
  fix: FixActionId | 'none';
}

export function agoText(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 45) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} hour${h === 1 ? '' : 's'} ago`;
  const d = Math.round(h / 24);
  return `${d} day${d === 1 ? '' : 's'} ago`;
}

/**
 * One sentence, no jargon (no RLS / JWT / PostgREST / auth tokens). This is the
 * ONLY place user-facing sync wording is built, so every screen agrees.
 */
export function describeStatus(input: StatusInput, email?: string | null, shopName?: string): PlainStatus {
  const who = (shopName || email || '').trim();
  if (!input.configured) {
    return { key: 'not-connected', text: 'Not connected — tap “Set up cloud backup” to start', tone: 'off', fix: 'open-setup' };
  }
  if (!input.online) {
    return input.pending > 0
      ? { key: 'offline-pending', text: `Offline — ${input.pending} change${input.pending === 1 ? '' : 's'} waiting to upload`, tone: 'warn', fix: 'check-internet' }
      : { key: 'offline', text: 'Offline — everything is saved on this phone', tone: 'warn', fix: 'check-internet' };
  }
  if (input.lastError && input.pending > 0) {
    return { key: 'error', text: 'Sync problem — tap Fix to see what happened', tone: 'error', fix: 'retry-test' };
  }
  if (!input.signedIn) {
    return { key: 'connected-signed-out', text: 'Connected — not signed in yet', tone: 'warn', fix: 'sign-in' };
  }
  if (input.syncing) {
    return { key: 'syncing', text: `Syncing${who ? ` as ${who}` : ''}…`, tone: 'busy', fix: 'none' };
  }
  if (input.pending > 0) {
    return { key: 'pending', text: `${input.pending} change${input.pending === 1 ? '' : 's'} waiting to upload${who ? ` — signed in as ${who}` : ''}`, tone: 'warn', fix: 'none' };
  }
  const at = input.lastSyncAt ? ` — all data synced ${agoText(Math.max(0, input.now - input.lastSyncAt))}` : ' — ready to sync';
  return { key: 'synced', text: `${who ? `Signed in as ${who}` : 'Signed in'}${at}`, tone: 'ok', fix: 'none' };
}

// ── Error → ONE Fix action ──────────────────────────────────────────────────

export type FixActionId = 'retry-test' | 're-enter-key' | 'sign-in' | 'resend-confirmation' | 'run-sql' | 'check-internet' | 'open-setup' | 'none';

export interface ErrorFix {
  plain: string;
  fix: FixActionId;
  fixLabel: string;
  details: string;
}

const FIX_LABELS: Record<FixActionId, string> = {
  'retry-test': '↻ Try the connection again',
  're-enter-key': '✎ Re-enter the key',
  'sign-in': '→ Sign in',
  'resend-confirmation': '✉ Resend the confirmation email',
  'run-sql': '⤓ Copy the setup steps',
  'check-internet': '⇄ Check internet & retry',
  'open-setup': '⚙ Set up cloud backup',
  none: 'OK',
};

export function fixLabel(id: FixActionId): string {
  return FIX_LABELS[id] || FIX_LABELS['retry-test'];
}

/**
 * Map a raw failure (network / auth / missing table) to plain words plus the
 * single next thing to tap. Never shows a bare error code on its own.
 */
export function explainErrorForOwner(rawError: string | undefined | null): ErrorFix {
  const raw = String(rawError || '').trim();
  const has = (re: RegExp) => re.test(raw);
  const details = raw.slice(0, 400);
  if (!raw) {
    return { plain: 'Nothing reported — try the connection again.', fix: 'retry-test', fixLabel: FIX_LABELS['retry-test'], details };
  }
  if (has(/network request failed|failed to fetch|timeout|timed out|offline|ENOTFOUND|EAI_AGAIN|ECONN/i)) {
    return { plain: 'We could not reach the internet (or your project is asleep).', fix: 'check-internet', fixLabel: FIX_LABELS['check-internet'], details };
  }
  if (has(/invalid api key|no api key|jwt|apikey|401|unauthorized/i) || has(/invalid.*key/i)) {
    return { plain: 'The key was not accepted. Copy the “anon public” key again from Supabase → Project Settings → API.', fix: 're-enter-key', fixLabel: FIX_LABELS['re-enter-key'], details };
  }
  if (has(/relation .* does not exist|could not find the table|schema cache|PGRST20|42P01|table .* not found/i)) {
    return { plain: 'Your project is reachable, but the shop tables are not set up yet.', fix: 'run-sql', fixLabel: FIX_LABELS['run-sql'], details };
  }
  if (has(/permission denied|row-level security|rls|42501/i)) {
    return { plain: 'Your project is set up, but this account is not allowed to do that yet.', fix: 'sign-in', fixLabel: FIX_LABELS['sign-in'], details };
  }
  if (has(/email not confirmed|not confirmed/i)) {
    return { plain: 'Your email is not confirmed yet. Open the email from Supabase and tap the confirm link.', fix: 'resend-confirmation', fixLabel: FIX_LABELS['resend-confirmation'], details };
  }
  if (has(/invalid login credentials|invalid credentials/i)) {
    return { plain: 'That email or password is not right for this project.', fix: 'sign-in', fixLabel: FIX_LABELS['sign-in'], details };
  }
  if (has(/user already registered|already been registered/i)) {
    return { plain: 'This email already has an account here — use Sign in instead of Create account.', fix: 'sign-in', fixLabel: FIX_LABELS['sign-in'], details };
  }
  if (has(/password should be at least|password is too short|weak password/i)) {
    return { plain: 'That password is too short. Use at least 6 characters.', fix: 'sign-in', fixLabel: FIX_LABELS['sign-in'], details };
  }
  if (has(/duplicate key|unique constraint/i)) {
    return { plain: 'This was already saved — nothing was duplicated.', fix: 'retry-test', fixLabel: FIX_LABELS['retry-test'], details };
  }
  return { plain: `Something went wrong: ${raw.slice(0, 160)}`, fix: 'retry-test', fixLabel: FIX_LABELS['retry-test'], details };
}

// ── Staff invite codes ──────────────────────────────────────────────────────

const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no 0/O/1/I/L confusion

function hash32(text: string, seed = 0x811c9dc5): number {
  let h = seed >>> 0;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

function encodeGroup(num: number, len: number): string {
  let n = num >>> 0;
  let out = '';
  for (let i = 0; i < len; i++) {
    out += CODE_ALPHABET[n % CODE_ALPHABET.length];
    n = Math.floor(n / CODE_ALPHABET.length);
  }
  return out;
}

function checkChar(body: string): string {
  return CODE_ALPHABET[hash32(`hashmi-invite:${body}`) % CODE_ALPHABET.length];
}

export interface InviteCode {
  code: string;
  shopName: string;
  role: StaffRole;
  /** Friendly note to show the owner next to the code. */
  shareText: string;
}

export type StaffRole = 'staff' | 'manager';

/**
 * A copyable join code. The code is a TYPED-FRIENDLY token (no 0/O/1/I/L) with
 * a check character; the project matches it to the shop on the server, so the
 * phone never needs to know another shop's id.
 */
export function makeInviteCode(shopName: string, seed: string, role: StaffRole = 'staff'): InviteCode {
  const name = (shopName || 'My shop').trim().slice(0, 40) || 'My shop';
  const r = role === 'manager' ? 'manager' : 'staff';
  const h1 = hash32(`${seed}:${name}:${r}`);
  const h2 = hash32(`${name}:${seed}`);
  const body = `${encodeGroup(h1, 4)}-${encodeGroup(h2, 4)}`;
  const code = `HSHMI-${body}${checkChar(body)}`;
  const shareText = `Join “${name}” on Hashmi: open the app → Settings → Set up cloud backup → step 3 → “Join a shop” and enter ${code} (role: ${roleLabel(r)}).`;
  return { code, shopName: name, role: r, shareText };
}

export interface ParsedInvite {
  ok: boolean;
  code: string;
  error: string;
}

/** Format check only — the server decides whether the code is real. */
export function parseInviteCode(input: string): ParsedInvite {
  const raw = (input || '').toUpperCase().replace(/\s+/g, '').replace(/^HSHMI-?/, '');
  if (!raw) return { ok: false, code: '', error: 'Enter the join code your shop owner sent you (it starts with HSHMI-).' };
  const cleaned = raw.replace(/[^A-Z0-9-]/g, '');
  const m = /^([A-Z0-9]{4})-?([A-Z0-9]{4})([A-Z0-9])$/.exec(cleaned);
  if (!m) return { ok: false, code: '', error: 'That code is not complete. It looks like HSHMI-ABCD-EFGH2.' };
  const body = `${m[1]}-${m[2]}`;
  if (m[3] !== checkChar(body)) {
    return { ok: false, code: '', error: 'That code has a typo — check the last character and try again.' };
  }
  return { ok: true, code: `HSHMI-${body}${m[3]}`, error: '' };
}

export function roleLabel(role: string | null | undefined): string {
  const r = String(role || '').toLowerCase();
  if (r === 'owner') return 'Owner';
  if (r === 'manager') return 'Manager';
  if (r === 'staff') return 'Staff';
  return 'Staff';
}

/** Confirm-before-joining text (guards against joining the wrong shop). */
export function confirmJoinText(shopName: string): string {
  const n = (shopName || '').trim() || 'this shop';
  return `Join “${n}”? Your phone will share this shop's stock, bills and khata from now on. Only continue if the owner of “${n}” sent you this code.`;
}

// ── Shop profile planning (idempotent) ──────────────────────────────────────

export interface ProfileRow {
  id?: string;
  shop_id?: string;
  role?: string;
  display_name?: string;
}

export interface ProfilePlanInput {
  userId: string;
  localShopName: string;
  existing?: ProfileRow | null;
}

export interface ProfilePlan {
  action: 'create' | 'reuse' | 'link';
  shopId: string;
  role: 'owner' | 'manager' | 'staff';
  displayName: string;
  reason: string;
}

/**
 * After a sign-in, decide what the shop profile needs — never creating a second
 * row for the same account (that is what duplicated profiles on re-login).
 */
export function profilePlan(input: ProfilePlanInput): ProfilePlan {
  const userId = (input.userId || '').trim();
  const name = (input.localShopName || '').trim().slice(0, 80);
  const existing = input.existing || null;
  if (existing && String(existing.id || '') === userId) {
    const shopId = String(existing.shop_id || userId);
    const role = String(existing.role || 'owner').toLowerCase();
    const safeRole: ProfilePlan['role'] = role === 'manager' ? 'manager' : role === 'staff' ? 'staff' : 'owner';
    return {
      action: shopId === userId ? 'reuse' : 'link',
      shopId,
      role: safeRole,
      displayName: String(existing.display_name || name || ''),
      reason: shopId === userId ? 'Your shop profile already exists on this account.' : 'This account is already linked to a shop.',
    };
  }
  return {
    action: 'create',
    shopId: userId,
    role: 'owner',
    displayName: name || 'My shop',
    reason: 'First sign-in on this phone — the shop profile is created from your local shop settings.',
  };
}

// ── Auto-sync decision ──────────────────────────────────────────────────────

export interface AutoSyncInput {
  configured: boolean;
  signedIn: boolean;
  online: boolean;
  pending: number;
  now: number;
  lastAttemptAt: number;
  /** Debounce so a burst of changes cannot hammer the network. */
  minIntervalMs?: number;
  force?: boolean;
}

export interface AutoSyncDecision {
  run: boolean;
  reason: string;
}

export const AUTO_SYNC_MIN_INTERVAL_MS = 8_000;

/**
 * When should the app sync by itself? On open, on reconnect, after sign-in and
 * after a key change — but always debounced, and never while offline or when
 * nothing is configured. (Conflicts keep the existing last-write-wins rules;
 * this function only decides timing.)
 */
export function shouldAutoSync(input: AutoSyncInput): AutoSyncDecision {
  if (!input.configured) return { run: false, reason: 'no project connected yet' };
  if (!input.signedIn) return { run: false, reason: 'not signed in' };
  if (!input.online) return { run: false, reason: 'offline — changes stay queued' };
  if (input.force) return { run: true, reason: 'explicit sync' };
  const min = Number.isFinite(input.minIntervalMs as number) ? Math.max(0, input.minIntervalMs as number) : AUTO_SYNC_MIN_INTERVAL_MS;
  const elapsed = Math.max(0, Number(input.now) - Number(input.lastAttemptAt || 0));
  if (input.lastAttemptAt && elapsed < min) {
    return { run: false, reason: `already tried ${Math.round(elapsed / 1000)}s ago — waiting a moment` };
  }
  return { run: true, reason: input.pending > 0 ? `${input.pending} change${input.pending === 1 ? '' : 's'} to upload` : 'checking for new data' };
}

// ── Copyable setup steps (the "run the SQL" guidance) ───────────────────────

/**
 * Plain-English setup checklist the owner (or whoever helps them) can share or
 * paste into a chat. Deliberately short: 5 numbered actions, no jargon, and it
 * points at the two SQL files that ship with the source.
 */
export function setupStepsText(): string {
  return [
    'HASHMI — cloud backup setup (5 minutes)',
    '1. On a computer, open https://supabase.com and sign in (free).',
    '2. Create a project (any name, keep the region closest to you).',
    '3. In the project: SQL Editor → New query → paste the whole of supabase/schema.sql from the Hashmi source → Run.',
    '4. Same place again: paste supabase/staff-invite-migration.sql → Run (this enables staff join codes).',
    '5. Project Settings → API: copy “Project URL” and the “anon public” (or “publishable”) key into the app → step 1 → Save & test.',
    'Then create your account in the app (step 2). Never share the secret / service_role key with anyone.',
  ].join('\n');
}

// ── Copy-details for support ────────────────────────────────────────────────

export interface CopyDetailsInput {
  url: string;
  keyOk: boolean;
  signedInAs?: string | null;
  shopName?: string | null;
  status: string;
  lastError?: string;
  appVersion?: string;
}

/** Support text — never includes the key itself, only whether it looked valid. */
export function copyDetails(input: CopyDetailsInput): string {
  return [
    `Hashmi cloud setup${input.appVersion ? ` (v${input.appVersion})` : ''}`,
    `Project URL: ${(input.url || '').trim() || '(not set)'}`,
    `Anon key: ${input.keyOk ? 'present (not shown)' : 'missing or invalid'}`,
    `Signed in as: ${(input.signedInAs || '').trim() || '(not signed in)'}`,
    `Shop: ${(input.shopName || '').trim() || '(not linked)'}`,
    `Status: ${(input.status || '').trim() || '(unknown)'}`,
    `Last error: ${(input.lastError || '').trim() || '(none)'}`,
  ].join('\n');
}
