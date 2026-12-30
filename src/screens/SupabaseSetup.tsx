// ── "Set up cloud backup" wizard (v1.2.5) ────────────────────────────────────
// The whole Supabase setup for a non-technical shop owner, in four numbered
// steps: 1 Connect → 2 Sign in → 3 Shop profile → 4 Sync.
//
// Rules this screen follows:
//   * only the anon / publishable key is ever asked for or stored (a secret key
//     is refused with an explanation),
//   * every failure is plain English with ONE primary Fix button plus "Copy
//     details" — never a bare error code, never a dead end,
//   * every screen has Back, and the step tabs are always tappable,
//   * signing in auto-creates/links the shop profile (never duplicates it) and
//     starts the sync, then the status line explains itself in plain words.

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, ScrollView, Share, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { screenBottomPad, shrinkChild } from '../layout';
import { Chip, F, NBButton, NBCard, NBInput, ScreenHeader, Sticker } from '../components';
import { APP_VERSION, COLORS } from '../constants';
import { useStore } from '../store';
import { saveShopSettings } from '../db';
import { getSupabaseConfig, signIn, signOut, signUp, currentUserEmail } from '../supabase';
import {
  createShopInvite, ensureShopProfileFromLocal, inviteShareText, listLinkedStaff,
  lookupInvite, probeConnection, redeemInvite, removeLinkedStaff, resendConfirmationEmail,
  sendPasswordResetEmail, type LinkedStaff, type ProbeResult,
} from '../cloudSetup';
import {
  confirmJoinText, copyDetails, currentStep, describeStatus, explainErrorForOwner, fixLabel,
  makeInviteCode, parseInviteCode, resolveSupabasePrefill, roleLabel, SETUP_STEPS, stepStatus,
  setupStepsText, testSummary, validateAnonKey, validateProjectUrl,
  type FixActionId, type SetupStepId, type StaffRole,
} from '../supabaseSetup';
import { logLocalError } from '../errorLog';
import { ErrorBoundary } from '../ErrorBoundary';

type Busy = '' | 'save' | 'test' | 'signin' | 'signup' | 'profile' | 'sync' | 'invite' | 'join' | 'staff' | 'reset';

export function SupabaseSetupInner({ params }: { params?: { step?: SetupStepId } }) {
  const store = useStore();
  const insets = useSafeAreaInsets();
  const [step, setStep] = useState<SetupStepId>(params?.step || 'connect');

  const [url, setUrl] = useState('');
  const [key, setKey] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [prefillNote, setPrefillNote] = useState('');

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  const [busy, setBusy] = useState<Busy>('');
  const [probe, setProbe] = useState<ProbeResult | null>(null);
  const [message, setMessage] = useState('');
  const [errorText, setErrorText] = useState('');
  const [signedInAs, setSignedInAs] = useState<string | null>(null);
  const [shopName, setShopName] = useState('');
  const [role, setRole] = useState('');
  const [profileReady, setProfileReady] = useState(false);

  const [inviteRole, setInviteRole] = useState<StaffRole>('staff');
  const [inviteCodeText, setInviteCodeText] = useState('');
  const [joinCode, setJoinCode] = useState('');
  const [staff, setStaff] = useState<LinkedStaff[]>([]);

  const urlCheck = useMemo(() => validateProjectUrl(url), [url]);
  const keyCheck = useMemo(() => validateAnonKey(key), [key]);
  const ready = urlCheck.ok && keyCheck.ok;

  // Prefill from saved settings → env → app.json (placeholders are ignored).
  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const cfg = await getSupabaseConfig();
        const s = store.settings;
        const prefill = resolveSupabasePrefill({
          saved: cfg.configured ? { url: cfg.url, key: cfg.anonKey } : null,
          env: { url: process.env.EXPO_PUBLIC_SUPABASE_URL || '', key: process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY || '' },
          appExtra: (() => {
            try {
              // eslint-disable-next-line @typescript-eslint/no-require-imports
              const extra = require('../../app.json')?.expo?.extra || {};
              return { url: String(extra.supabaseUrl || ''), key: String(extra.supabaseAnonKey || '') };
            } catch { return { url: '', key: '' }; }
          })(),
        });
        if (!alive) return;
        setUrl((prev) => prev || prefill.url || (s?.supabaseUrl || ''));
        setKey((prev) => prev || prefill.anonKey || (s?.supabaseAnonKey || ''));
        setPrefillNote(prefill.note);
        setSignedInAs(await currentUserEmail().catch(() => null));
      } catch { /* prefill is a convenience, never a blocker */ }
    })();
    return () => { alive = false; };
  }, [store.settings]);

  const state = useMemo(() => ({
    connected: probe ? probe.steps[0]?.ok === true && probe.keyOk : false,
    signedIn: !!signedInAs,
    profileReady,
    lastSyncAt: store.syncStatus.lastSyncAt || 0,
  }), [probe, signedInAs, profileReady, store.syncStatus.lastSyncAt]);

  const statuses = stepStatus(state);
  const suggested = currentStep(state);

  const plain = describeStatus({
    configured: !!state.connected,
    signedIn: state.signedIn,
    online: true,
    pending: store.syncStatus.pending || 0,
    lastSyncAt: store.syncStatus.lastSyncAt || 0,
    now: Date.now(),
    lastError: store.syncStatus.lastError,
    syncing: store.syncStatus.state === 'syncing',
  }, signedInAs, shopName);

  const fail = useCallback((e: unknown) => {
    const msg = e instanceof Error ? e.message : String(e);
    setErrorText(msg);
    setMessage(explainErrorForOwner(msg).plain);
    void logLocalError('supabase-setup', e);
  }, []);

  // ── Step 1: save + one-tap test ───────────────────────────────────────────
  const saveKeys = useCallback(async () => {
    const u = validateProjectUrl(url);
    const k = validateAnonKey(key);
    if (!u.ok) { setMessage(u.error); setStep('connect'); return false; }
    if (!k.ok) { setMessage(k.error); setStep('connect'); return false; }
    await saveShopSettings({ supabaseUrl: u.value, supabaseAnonKey: k.value });
    await store.reloadSettings();
    setUrl(u.value);
    setKey(k.value);
    return true;
  }, [url, key, store]);

  const runTest = useCallback(async () => {
    setBusy('test');
    setMessage('');
    setErrorText('');
    try {
      const saved = await saveKeys();
      if (!saved) return;
      const res = await probeConnection();
      setProbe(res);
      const summary = testSummary(res.steps);
      setMessage(`${summary.ok ? '✓' : '✗'} ${summary.headline} — ${summary.plain}`);
      if (res.error) setErrorText(res.error);
      if (summary.ok) {
        await store.refreshSyncStatus();
        if (!res.signedInAs) setStep('account');
        else setStep('profile');
      }
    } catch (e) { fail(e); } finally { setBusy(''); }
  }, [saveKeys, store, fail]);

  // ── Step 2: account ───────────────────────────────────────────────────────
  const doSignIn = useCallback(async () => {
    if (!email.trim() || !password) { setMessage('Type your email and password first.'); return; }
    setBusy('signin');
    setMessage('');
    setErrorText('');
    try {
      const saved = await saveKeys();
      if (!saved) return;
      const r = await signIn(email, password);
      if (!r.ok) {
        const fx = explainErrorForOwner(r.error);
        setMessage(`✗ ${fx.plain}`);
        setErrorText(r.error || '');
        return;
      }
      setSignedInAs(r.email || email.trim());
      setPassword(''); setConfirm('');
      const prof = await ensureShopProfileFromLocal();
      setProfileReady(prof.ok);
      setShopName(prof.shopName);
      setRole(prof.role);
      await store.refreshSyncStatus();
      setMessage(prof.ok
        ? `✓ Signed in as ${r.email || email.trim()}${prof.shopName ? ` — shop “${prof.shopName}” is linked` : ''}. Syncing starts automatically.`
        : `Signed in, but the shop profile could not be prepared: ${prof.error || 'unknown error'}`);
      if (r.profileError) setErrorText(r.profileError);
      setStep(prof.ok ? 'sync' : 'profile');
      if (prof.ok) void store.runSync(false, true).then(() => store.refreshSyncStatus()).catch(() => undefined);
    } catch (e) { fail(e); } finally { setBusy(''); }
  }, [email, password, saveKeys, store, fail]);

  const doSignUp = useCallback(async () => {
    if (!email.trim()) { setMessage('Type the email you want to use.'); return; }
    if (password.length < 6) { setMessage('Use a password with at least 6 characters.'); return; }
    if (password !== confirm) { setMessage('The two passwords do not match — retype them.'); return; }
    setBusy('signup');
    setMessage('');
    setErrorText('');
    try {
      const saved = await saveKeys();
      if (!saved) return;
      const r = await signUp(email, password);
      if (!r.ok) {
        const fx = explainErrorForOwner(r.error);
        setMessage(`✗ ${fx.plain}`);
        setErrorText(r.error || '');
        return;
      }
      if (r.needsConfirmation) {
        setMessage(`Almost done — we emailed ${r.email || email.trim()}. Open that email and tap the confirm link, then come back and Sign in.`);
        setErrorText('email not confirmed');
        return;
      }
      setSignedInAs(r.email || email.trim());
      setPassword(''); setConfirm('');
      const prof = await ensureShopProfileFromLocal();
      setProfileReady(prof.ok);
      setShopName(prof.shopName);
      setRole(prof.role);
      await store.refreshSyncStatus();
      setMessage(`✓ Shop account created${prof.shopName ? ` — “${prof.shopName}”` : ''}. Your first sync starts by itself.`);
      setStep('sync');
      void store.runSync(false, true).then(() => store.refreshSyncStatus()).catch(() => undefined);
    } catch (e) { fail(e); } finally { setBusy(''); }
  }, [email, password, confirm, saveKeys, store, fail]);

  const doForgot = useCallback(async () => {
    setBusy('reset');
    try {
      const r = await sendPasswordResetEmail(email);
      setMessage(r.plain);
      if (r.details) setErrorText(r.details);
    } catch (e) { fail(e); } finally { setBusy(''); }
  }, [email, fail]);

  // ── Step 3: profile / staff ───────────────────────────────────────────────
  const prepareProfile = useCallback(async () => {
    setBusy('profile');
    setMessage('');
    try {
      const prof = await ensureShopProfileFromLocal();
      setProfileReady(prof.ok);
      setShopName(prof.shopName);
      setRole(prof.role);
      setMessage(prof.ok
        ? `✓ Shop profile ready${prof.shopName ? ` — “${prof.shopName}”` : ''}. ${prof.plan?.reason || ''}`
        : `Could not prepare the shop profile: ${prof.error || 'unknown error'}`);
      if (!prof.ok && prof.error) setErrorText(prof.error);
      if (prof.ok) return true;
      return false;
    } catch (e) { fail(e); return false; } finally { setBusy(''); }
  }, [fail]);

  const makeCode = useCallback(async () => {
    setBusy('invite');
    setMessage('');
    try {
      const made = makeInviteCode(shopName || store.settings?.shopName || 'My shop', `${Date.now()}-${Math.random()}`, inviteRole);
      const res = await createShopInvite(made.code, made.shopName, inviteRole);
      if (!res.ok) { setMessage(`✗ ${res.plain}`); if (res.details) setErrorText(res.details); return; }
      setInviteCodeText(made.code);
      setMessage(`✓ ${res.plain} Share the code or the message below.`);
      void refreshStaff();
    } catch (e) { fail(e); } finally { setBusy(''); }
  }, [shopName, inviteRole, store.settings?.shopName, fail]);

  const refreshStaff = useCallback(async () => {
    setBusy((b) => b || 'staff');
    try {
      const r = await listLinkedStaff();
      if (r.ok) setStaff(r.staff);
    } catch { /* list is optional */ } finally { setBusy(''); }
  }, []);

  const shareInvite = useCallback(async () => {
    try {
      await Share.share({ message: inviteShareText(shopName || 'My shop', inviteCodeText, roleLabel(inviteRole)) });
    } catch { store.toast('Sharing is not available here — copy the code instead.'); }
  }, [shopName, inviteCodeText, inviteRole, store]);

  const joinShop = useCallback(async () => {
    const parsed = parseInviteCode(joinCode);
    if (!parsed.ok) { setMessage(parsed.error); return; }
    setBusy('join');
    setMessage('');
    try {
      const found = await lookupInvite(parsed.code);
      if (!found.ok) { setMessage(`✗ ${found.plain}`); if (found.details) setErrorText(found.details); return; }
      Alert.alert('Join this shop?', confirmJoinText(found.shopName), [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Join shop',
          onPress: () => void (async () => {
            setBusy('join');
            try {
              const res = await redeemInvite(parsed.code);
              if (!res.ok) { setMessage(`✗ ${res.plain}`); if (res.details) setErrorText(res.details); return; }
              setShopName(res.shopName);
              setRole(res.role);
              setProfileReady(true);
              setJoinCode('');
              await store.runSync(false, true).catch(() => undefined);
              await store.refreshSyncStatus();
              setMessage(`✓ ${res.plain}`);
              setStep('sync');
            } catch (e) { fail(e); } finally { setBusy(''); }
          })(),
        },
      ]);
    } catch (e) { fail(e); } finally { setBusy(''); }
  }, [joinCode, store, fail]);

  const dropStaff = useCallback((member: LinkedStaff) => {
    Alert.alert('Remove this person?', `${member.name || member.id} will stop syncing this shop on their next connection. Their phone keeps the data already downloaded.`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Remove',
        onPress: () => void (async () => {
          const r = await removeLinkedStaff(member.id);
          store.toast(r.plain);
          if (r.ok) setStaff((prev) => prev.filter((s) => s.id !== member.id));
        })(),
      },
    ]);
  }, [store]);

  useEffect(() => {
    if (step !== 'profile' || !signedInAs) return;
    void refreshStaff();
  }, [step, signedInAs, refreshStaff]);

  // ── Step 4: sync ──────────────────────────────────────────────────────────
  const syncNow = useCallback(async () => {
    setBusy('sync');
    setMessage('');
    try {
      const r = await store.runSync(false, true);
      await store.refreshSyncStatus();
      setMessage(r?.message || 'Sync checked');
      if (r && r.state !== 'synced') setErrorText(r.message || '');
    } catch (e) { fail(e); } finally { setBusy(''); }
  }, [store, fail]);

  // No clipboard dependency: the share sheet (which includes “Copy”) carries
  // the details, and the text is also shown on screen so nothing is a dead end.
  const copyForSupport = useCallback(async () => {
    const text = copyDetails({
      url, keyOk: keyCheck.ok, signedInAs, shopName,
      status: plain.text, lastError: errorText || store.syncStatus.lastError || '', appVersion: APP_VERSION,
    });
    try {
      await Share.share({ message: text });
    } catch {
      setMessage(text);
      store.toast('Select and copy the text below');
    }
  }, [url, keyCheck.ok, signedInAs, shopName, plain.text, errorText, store]);

  const shareSetupSteps = useCallback(async () => {
    try {
      await Share.share({ message: setupStepsText() });
    } catch {
      setMessage(setupStepsText());
    }
  }, []);

  const fix = useCallback((action: FixActionId) => {
    switch (action) {
      case 'retry-test': setStep('connect'); void runTest(); break;
      case 're-enter-key': setStep('connect'); setKey(''); setMessage('Paste the anon public key again (Project Settings → API).'); break;
      case 'sign-in': setStep('account'); break;
      case 'resend-confirmation':
        void resendConfirmationEmail(email).then((r) => setMessage(r.plain));
        break;
      case 'run-sql':
        setMessage('Your project is reachable — it just needs the shop tables. Here are the exact steps:');
        void shareSetupSteps();
        break;
      case 'check-internet': setStep('connect'); void runTest(); break;
      case 'open-setup': setStep('connect'); break;
      default: break;
    }
  }, [runTest, email, store]);

  const errFix = errorText ? explainErrorForOwner(errorText) : null;
  const summary = probe ? testSummary(probe.steps) : null;

  const stepCard = (id: SetupStepId, index: number) => {
    const st = statuses[id];
    const meta = SETUP_STEPS[index];
    return (
      <Chip
        key={id}
        label={`${st === 'done' ? '✓' : index + 1}. ${meta.title}`}
        small
        selected={step === id}
        onPress={() => setStep(id)}
      />
    );
  };

  return (
    <View style={{ flex: 1, backgroundColor: COLORS.bg }}>
      <View style={{ paddingTop: insets.top + 4 }}>
        <ScreenHeader
          title="Set up cloud backup"
          subtitle="4 short steps · only the public anon key is used"
          onBack={store.goBack}
          badge={<Sticker text={statuses.sync === 'done' ? 'SYNCED' : 'SETUP'} variant={statuses.sync === 'done' ? 'lime' : 'purple'} />}
        />
      </View>
      {/* v1.3.1: this was a plain <View>, so on a 360×640 phone the last card
          and its buttons fell below the fold with no way to scroll to them.
          It is now a ScrollView with bottom padding that clears the nav bar and
          the home indicator, and the body is allowed to grow (flexGrow: 1). */}
      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={{ flexGrow: 1, paddingBottom: screenBottomPad(insets.bottom) }}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        showsVerticalScrollIndicator={false}
      >
        {/* Status line — always plain English, never jargon. */}
        <View style={{ paddingHorizontal: 16, paddingBottom: 8 }}>
          <View style={{
            borderWidth: 1, borderColor: COLORS.borderSoft, borderRadius: 14, padding: 11, backgroundColor: COLORS.white,
          }}>
            <Text style={{ fontFamily: F.bodyBlack, fontSize: 13, color: COLORS.black }}>{plain.text}</Text>
            {store.syncStatus.lastError ? (
              <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted, marginTop: 3 }}>
                Last problem: {explainErrorForOwner(store.syncStatus.lastError).plain}
              </Text>
            ) : null}
          </View>
        </View>

        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, paddingHorizontal: 16, paddingBottom: 8 }}>
          {SETUP_STEPS.map((s, i) => stepCard(s.id, i))}
        </View>

        <View style={{ flex: 1, minWidth: 0, paddingHorizontal: 16, gap: 12, paddingBottom: 12 }}>
          <NBCard style={{ gap: 10 }}>
            <Text style={{ fontFamily: F.black, fontSize: 16, color: COLORS.black }}>
              {step === 'connect' ? '1 · Connect your project'
                : step === 'account' ? '2 · Create account or sign in'
                  : step === 'profile' ? '3 · Shop profile & staff'
                    : '4 · Sync'}
            </Text>
            <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>
              {step === 'connect'
                ? 'In Supabase: Project Settings → API → copy “Project URL” and the “anon public” (or “publishable”) key. Paste them below.'
                : step === 'account'
                  ? 'Use any email + password you own. New here? Create the shop account. Joining a shop your owner already set up? Sign in, then use the join code in step 3.'
                  : step === 'profile'
                    ? 'Your shop profile is created automatically from your shop name. Staff join with a code from their owner.'
                    : 'Nothing to do — backup runs on its own whenever this phone is online. You can force it any time.'}
            </Text>
            <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>{prefillNote}</Text>
          </NBCard>

          {step === 'connect' ? (
            <NBCard style={{ gap: 10 }}>
              <NBInput
                label="Project URL"
                value={url}
                onChangeText={setUrl}
                placeholder="https://yourproject.supabase.co"
                autoCapitalize="none"
                keyboardType="url"
                hint="It ends in .supabase.co — not the dashboard link."
              />
              <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap', minWidth: 0 }}>
                <Chip label={showKey ? 'Hide key' : 'Show key'} small onPress={() => setShowKey((v) => !v)} />
                <Chip
                  label="Paste help"
                  small
                  onPress={() => setMessage('Tap a box, then press and hold → “Paste” (every phone keyboard has it). Paste the Project URL in the first box and the anon key in the second.')}
                />
              </View>
              <NBInput
                label="Anon public / publishable key"
                value={key}
                onChangeText={setKey}
                placeholder="eyJhbGciOi… or sb_publishable_…"
                autoCapitalize="none"
                secureTextEntry={!showKey}
                hint="Public key only. Never paste a secret / service_role key — the app refuses it."
              />
              {url && !urlCheck.ok ? <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.red }}>{urlCheck.error}</Text> : null}
              {key && !keyCheck.ok ? <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.red }}>{keyCheck.error}</Text> : null}
              <NBButton
                title={busy === 'test' ? 'Testing…' : '✓ Save & test connection'}
                variant="lime"
                loading={busy === 'test'}
                disabled={!ready || !!busy}
                onPress={() => void runTest()}
              />
              {probe ? (
                <View style={{ gap: 4 }}>
                  {probe.steps.map((s) => (
                    <View key={s.id} style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap', minWidth: 0 }}>
                      <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: s.ok ? COLORS.black : COLORS.red }}>
                        {s.ok ? '✓' : '✗'}
                      </Text>
                      <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted, flex: 1 }}>
                        {s.label} · {s.plain} <Text style={{ color: COLORS.muted }}>({s.ms} ms)</Text>
                      </Text>
                    </View>
                  ))}
                  {summary ? (
                    <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.black }}>{summary.plain}</Text>
                  ) : null}
                </View>
              ) : null}
              <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap', minWidth: 0 }}>
                <NBButton title="Next →" variant="black" onPress={() => setStep(probe && summary?.ok ? (signedInAs ? 'profile' : 'account') : 'connect')} style={{ flex: 1 }} />
                <NBButton title="Setup steps" variant="white" onPress={() => void shareSetupSteps()} style={{ flex: 1 }} />
              </View>
            </NBCard>
          ) : null}

          {step === 'account' ? (
            <NBCard style={{ gap: 10 }}>
              <NBInput label="Email" value={email} onChangeText={setEmail} placeholder="you@yourshop.in" autoCapitalize="none" keyboardType="email-address" />
              <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap', minWidth: 0 }}>
                <Chip label={showPassword ? 'Hide password' : 'Show password'} small onPress={() => setShowPassword((v) => !v)} />
              </View>
              <NBInput label="Password" value={password} onChangeText={setPassword} placeholder="at least 6 characters" secureTextEntry={!showPassword} />
              <NBInput label="Confirm password (new accounts)" value={confirm} onChangeText={setConfirm} placeholder="type it again" secureTextEntry={!showPassword} />
              <NBButton title={busy === 'signin' ? 'Signing in…' : '→ Sign in'} variant="lime" loading={busy === 'signin'} onPress={() => void doSignIn()} />
              <NBButton title={busy === 'signup' ? 'Creating…' : '＋ Create shop account'} variant="white" loading={busy === 'signup'} onPress={() => void doSignUp()} />
              <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap', minWidth: 0 }}>
                <NBButton title="Forgot password" variant="outline" loading={busy === 'reset'} onPress={() => void doForgot()} style={{ flex: 1 }} />
                <NBButton title="Resend confirmation" variant="outline" onPress={() => void resendConfirmationEmail(email).then((r) => setMessage(r.plain))} style={{ flex: 1 }} />
              </View>
              {signedInAs ? (
                <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.black }}>✓ Signed in as {signedInAs}</Text>
              ) : null}
              <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap', minWidth: 0 }}>
                <NBButton title="← Back" variant="outline" onPress={() => setStep('connect')} style={{ flex: 1 }} />
                <NBButton title="Next →" variant="black" onPress={() => setStep('profile')} style={{ flex: 1 }} />
              </View>
            </NBCard>
          ) : null}

          {step === 'profile' ? (
            <>
              <NBCard style={{ gap: 10 }}>
                <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.black }}>YOUR SHOP</Text>
                <Text style={{ fontFamily: F.body, fontSize: 12, color: COLORS.black }}>
                  {shopName ? `Linked shop: “${shopName}”` : 'No shop linked yet on this account.'}
                </Text>
                {role ? <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>Your role: {roleLabel(role)}</Text> : null}
                <NBButton title={busy === 'profile' ? 'Preparing…' : '↻ Create / refresh my shop profile'} variant="lime" loading={busy === 'profile'} onPress={() => void prepareProfile()} />
                <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>
                  The profile is made from your shop name in Settings and is never duplicated, even if you sign in again.
                </Text>
              </NBCard>

              <NBCard style={{ gap: 10 }}>
                <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.black }}>OWNER · INVITE STAFF</Text>
                <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap', minWidth: 0 }}>
                  <Chip label="Staff" small selected={inviteRole === 'staff'} onPress={() => setInviteRole('staff')} />
                  <Chip label="Manager" small selected={inviteRole === 'manager'} onPress={() => setInviteRole('manager')} />
                </View>
                <NBButton title={busy === 'invite' ? 'Creating…' : '✚ Create a join code'} variant="black" loading={busy === 'invite'} onPress={() => void makeCode()} />
                {inviteCodeText ? (
                  <>
                    <Text style={{ fontFamily: F.bodyBlack, fontSize: 18, color: COLORS.black, letterSpacing: 1 }}>{inviteCodeText}</Text>
                    <NBButton title="Share the code" variant="white" onPress={() => void shareInvite()} />
                  </>
                ) : null}
                {staff.length ? (
                  <View style={{ gap: 6 }}>
                    <Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.muted }}>LINKED STAFF</Text>
                    {staff.map((m) => (
                      <View key={m.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 8, minWidth: 0 }}>
                        <Text style={{ fontFamily: F.body, fontSize: 12, color: COLORS.black, flex: 1 }} numberOfLines={1}>
                          {m.name || m.id} · {roleLabel(m.role)}
                        </Text>
                        <Chip label="Remove" small onPress={() => dropStaff(m)} />
                      </View>
                    ))}
                  </View>
                ) : null}
              </NBCard>

              <NBCard style={{ gap: 10 }}>
                <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.black }}>STAFF · JOIN A SHOP</Text>
                <NBInput label="Join code" value={joinCode} onChangeText={setJoinCode} placeholder="HSHMI-XXXX-XXXXX" autoCapitalize="characters" />
                <NBButton title={busy === 'join' ? 'Checking…' : '→ Join this shop'} variant="purple" loading={busy === 'join'} onPress={() => void joinShop()} />
                <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>
                  You will see the shop name and confirm before anything is linked.
                </Text>
              </NBCard>

              <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap', minWidth: 0 }}>
                <NBButton title="← Back" variant="outline" onPress={() => setStep('account')} style={{ flex: 1 }} />
                <NBButton title="Next →" variant="black" onPress={() => setStep('sync')} style={{ flex: 1 }} />
              </View>
            </>
          ) : null}

          {step === 'sync' ? (
            <NBCard style={{ gap: 10 }}>
              <Text style={{ fontFamily: F.bodyBlack, fontSize: 13, color: COLORS.black }}>{plain.text}</Text>
              <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>
                Changes are saved on this phone first and upload when online. Pending now: {store.syncStatus.pending || 0}.
                Last successful sync: {store.syncStatus.lastSyncAt ? new Date(store.syncStatus.lastSyncAt).toLocaleString() : 'not yet'}.
              </Text>
              <NBButton title={busy === 'sync' ? 'Syncing…' : '⟳ Sync now'} variant="lime" loading={busy === 'sync'} onPress={() => void syncNow()} />
              <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap', minWidth: 0 }}>
                <NBButton
                  title="Sign out"
                  variant="outline"
                  onPress={() => void (async () => {
                    await signOut().catch(() => undefined);
                    setSignedInAs(null);
                    setProfileReady(false);
                    setMessage('Signed out — nothing is deleted, sync just pauses.');
                    await store.refreshSyncStatus();
                  })()}
                  style={{ flex: 1 }}
                />
                <NBButton title="Copy details" variant="white" onPress={() => void copyForSupport()} style={{ flex: 1 }} />
              </View>
              <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap', minWidth: 0 }}>
                <NBButton title="← Back" variant="outline" onPress={() => setStep('profile')} style={{ flex: 1 }} />
                <NBButton title="Done" variant="black" onPress={() => store.goBack()} style={{ flex: 1 }} />
              </View>
            </NBCard>
          ) : null}

          {/* One message line + ONE primary Fix button + Copy details. */}
          {message ? (
            <NBCard style={{ gap: 8 }}>
              <Text style={{ fontFamily: F.bodyBold, fontSize: 12, color: COLORS.black }}>{message}</Text>
              {errFix ? (
                <>
                  <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>{errFix.plain}</Text>
                  <NBButton title={fixLabel(errFix.fix)} variant="lime" onPress={() => fix(errFix.fix)} />
                </>
              ) : null}
              <NBButton title="Copy details for support" variant="white" onPress={() => void copyForSupport()} />
            </NBCard>
          ) : null}

          <Text style={{ fontFamily: F.body, fontSize: 10, color: COLORS.muted }}>
            Suggested next step: {suggested === 'done' ? 'everything is set up — you can go back' : SETUP_STEPS.find((s) => s.id === suggested)?.title}. Local data stays on this phone; the cloud is a backup, and only the public anon key is ever stored.
          </Text>
        </View>
      </ScrollView>
    </View>
  );
}

/** Boundary-wrapped screen: setup must never force-close the app. */
export function SupabaseSetupScreen({ params }: { params?: { step?: SetupStepId } }) {
  const store = useStore();
  return (
    <ErrorBoundary
      where="supabase-setup"
      title="Cloud setup hit a problem"
      help="Your data is untouched. Go back and open Settings → Set up cloud backup again."
      actions={[{ title: '← Go back', variant: 'black', onPress: () => store.goBack() }]}
    >
      <SupabaseSetupInner params={params} />
    </ErrorBoundary>
  );
}
