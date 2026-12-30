// Settings — shop/UPI, language, Supabase backend, backup JSON/CSV,
// cloud restore, security, danger zone. Every control does real work.

import { useCallback, useEffect, useState } from 'react';
import { Alert, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Chip, F, NBButton, NBCard, NBInput, ScreenHeader, Segmented, Sticker } from '../components';
import { APP_VERSION, COLORS } from '../constants';
import { useStore } from '../store';
import {
  BACKUP_TABLES, clearBusinessData, clearCatalog, exportAllData, getSetting, importAllData,
  importCsvRows, saveShopSettings, setLastPullMap, setSetting,
} from '../db';
import { getCatalogueCount } from '../catalogue';
import { dateTimeFmt, num, rowsToCsv, todayKey } from '../format';
import { clearLookupCache, listQueue, processLookupQueue, readCodeMap, getCachedCandidates } from '../lookup';
import {
  currentUserEmail, getSupabaseConfig, signIn, signOut, signUp, testConnection,
} from '../supabase';
import { pickBackupJson, pickCsvRows, shareFile, writeExportFile } from '../services';
import { setEmbeddingsOptIn } from '../embeddingSearch';
import { RERANK_SETTING_KEYS, RERANK_UNAVAILABLE_TEXT, persistedValues, readPersisted } from '../rerankGuard';
import type { Lang } from '../i18n';
import { describeStatus, fixLabel } from '../supabaseSetup';

type CsvTable = 'items' | 'customers' | 'suppliers';

export function SettingsScreen() {
  const store = useStore();
  const insets = useSafeAreaInsets();
  const s = store.settings;

  const [shopName, setShopName] = useState('');
  const [ownerName, setOwnerName] = useState('');
  const [phone, setPhone] = useState('');
  const [address, setAddress] = useState('');
  const [city, setCity] = useState('');
  const [stateName, setStateName] = useState('');
  const [gstin, setGstin] = useState('');
  const [upiId, setUpiId] = useState('');
  const [intra, setIntra] = useState(true);
  const [defaultWarehouse, setDefaultWarehouse] = useState('Main Shop');

  const [sbUrl, setSbUrl] = useState('');
  const [sbKey, setSbKey] = useState('');
  const [ocrKey, setOcrKey] = useState('');
  const [sbSource, setSbSource] = useState('');
  const [signedEmail, setSignedEmail] = useState<string | null>(null);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [backendBusy, setBackendBusy] = useState('');
  const [backendMsg, setBackendMsg] = useState('');

  const [clearText, setClearText] = useState('');
  const [csvTable, setCsvTable] = useState<CsvTable>('items');
  const [busy, setBusy] = useState('');

  useEffect(() => {
    if (!s) return;
    setShopName(s.shopName); setOwnerName(s.ownerName); setPhone(s.phone);
    setAddress(s.address); setCity(s.city); setStateName(s.state);
    setGstin(s.gstin); setUpiId(s.upiId); setIntra(s.intraState);
    setOcrKey(s.ocrApiKey);
    // Backend inputs prefer explicitly saved settings; config source shown
    // honestly. Never clobber values the user is typing but hasn't saved yet
    // (a background settings reload must not wipe the URL/key mid-entry).
    setSbUrl((prev) => prev || s.supabaseUrl || '');
    setSbKey((prev) => prev || s.supabaseAnonKey || '');
    getSetting('default_warehouse', 'Main Shop').then(setDefaultWarehouse).catch(() => undefined);
    getSupabaseConfig().then(async (cfg) => {
      setSbSource(cfg.configured ? `configured via ${cfg.source}` : 'not configured');
      if (!s.supabaseUrl && cfg.url) setSbUrl(cfg.url);
      if (!s.supabaseAnonKey && cfg.anonKey) setSbKey(cfg.anonKey);
      setSignedEmail(await currentUserEmail());
    }).catch(() => undefined);
  }, [s]);

  const saveShop = useCallback(async () => {
    setBusy('shop');
    try {
      await saveShopSettings({
        shopName: shopName.trim(), ownerName: ownerName.trim(), phone: phone.trim(),
        address: address.trim(), city: city.trim(), state: stateName.trim(),
        gstin: gstin.trim().toUpperCase(), upiId: upiId.trim(), intraState: intra,
        ocrApiKey: ocrKey.trim(), supabaseUrl: sbUrl.trim(), supabaseAnonKey: sbKey.trim(),
      });
      await setSetting('default_warehouse', defaultWarehouse.trim() || 'Main Shop');
      await store.reloadSettings();
      await store.refreshSyncStatus();
      store.bump();
      store.toast('Settings saved ✓');
    } catch (e:any) {
      store.toast(e?.message || 'Save failed');
    } finally { setBusy(''); }
  }, [shopName, ownerName, phone, address, city, stateName, gstin, upiId, intra, ocrKey, sbUrl, sbKey, defaultWarehouse, store]);

  // Same plain-English status the wizard shows (single source of wording).
  const plainStatus = describeStatus({
    configured: sbSource.includes('configured'),
    signedIn: !!signedEmail,
    online: true,
    pending: store.syncStatus.pending || 0,
    lastSyncAt: store.syncStatus.lastSyncAt || 0,
    now: Date.now(),
    lastError: store.syncStatus.lastError,
    syncing: store.syncStatus.state === 'syncing',
  }, signedEmail, s?.shopName || '');

  const doTest = useCallback(async () => {
    setBackendBusy('test');
    setBackendMsg('');
    try {
      // Save first so the probe uses exactly what the user typed.
      await saveShopSettings({ supabaseUrl: sbUrl.trim(), supabaseAnonKey: sbKey.trim() });
      await store.reloadSettings();
      const r = await testConnection();
      setBackendMsg(r.ok ? '✓ Connected — Supabase answered. Now sign in below, then Sync.' : `✗ ${r.error || 'Connection failed'}`);
      if (r.ok) setSbSource('configured via settings');
    } catch (e:any) {
      setBackendMsg(`✗ ${e?.message || 'Connection test failed before it could run'}`);
    } finally { setBackendBusy(''); }
  }, [sbUrl, sbKey, store]);

  const doSignIn = useCallback(async () => {
    if (!email.trim() || !password) { store.toast('Enter email + password'); return; }
    setBackendBusy('signin');
    try {
      await saveShopSettings({ supabaseUrl: sbUrl.trim(), supabaseAnonKey: sbKey.trim() });
      const r = await signIn(email, password);
      if (r.ok) {
        setSignedEmail(r.email || email.trim());
        setPassword('');
        setBackendMsg('✓ Signed in as ' + (r.email || email.trim()) + ' — tap Sync Now.');
        await store.refreshSyncStatus();
      } else {
        setBackendMsg(`✗ ${r.error || 'Sign-in failed'}`);
      }
      if (r.ok && r.profileError) setBackendMsg(`⚠ ${r.profileError}`);
    } catch (e:any) {
      setBackendMsg(`✗ ${e?.message || 'Sign-in failed before it could run'}`);
    } finally { setBackendBusy(''); }
  }, [email, password, sbUrl, sbKey, store]);

  const doSignUp = useCallback(async () => {
    if (!email.trim() || !password) { store.toast('Enter email + password'); return; }
    if (password.length < 6) { store.toast('Password must be at least 6 characters'); return; }
    setBackendBusy('signup');
    try {
      await saveShopSettings({ supabaseUrl: sbUrl.trim(), supabaseAnonKey: sbKey.trim() });
      const r = await signUp(email, password);
      if (!r.ok) {
        setBackendMsg(`✗ ${r.error || 'Sign-up failed'}`);
      } else if (r.needsConfirmation) {
        setBackendMsg('Account created — check your inbox and confirm the email, then Sign in. (Faster setup: turn OFF “Confirm email” in Supabase → Authentication → Providers → Email — see BACKEND-SETUP.md.)');
      } else {
        setSignedEmail(r.email || email.trim());
        setPassword('');
        setBackendMsg('✓ Shop account created + signed in as ' + (r.email || email.trim()) + (r.profileError ? '' : ' — your shop profile was created automatically. Tap Sync Now.') + (r.profileError ? ` ⚠ ${r.profileError}` : ''));
        await store.refreshSyncStatus();
      }
    } catch (e:any) {
      setBackendMsg(`✗ ${e?.message || 'Sign-up failed before it could run'}`);
    } finally { setBackendBusy(''); }
  }, [email, password, sbUrl, sbKey, store]);

  const doSync = useCallback(async (full: boolean) => {
    setBackendBusy(full ? 'backup' : 'sync');
    setBackendMsg('');
    try {
      await saveShopSettings({ supabaseUrl: sbUrl.trim(), supabaseAnonKey: sbKey.trim() });
      const report = await store.runSync(full, true);
      await store.refreshSyncStatus();
      setBackendMsg(report?.message || 'Sync checked');
      store.toast(report?.message || 'Sync checked');
    } catch (e:any) {
      setBackendMsg(`✗ ${e?.message || 'Sync failed before it could run'}`);
      store.toast(e?.message || 'Sync failed');
    } finally { setBackendBusy(''); }
  }, [sbUrl, sbKey, store]);

  const cloudRestore = useCallback(async () => {
    Alert.alert('Restore from cloud?', 'This resets the pull watermark and downloads every newer cloud record, then re-derives stock quantities from the cloud stock ledger. Local data stays — last-write-wins per record.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Restore now', onPress: () => void (async () => {
          await setLastPullMap({});
          await doSync(false);
        })(),
      },
    ]);
  }, [doSync]);

  const exportJson = useCallback(async () => {
    setBusy('exp');
    try {
      const data = await exportAllData();
      const uri = await writeExportFile(`hashmi-backup-${todayKey()}.json`, JSON.stringify(data, null, 2));
      const ok = await shareFile(uri, 'Hashmi backup JSON', 'application/json');
      if (!ok) store.toast('Sharing unavailable on this device');
    } catch (e:any) {
      store.toast(e?.message || 'Export failed');
    } finally { setBusy(''); }
  }, [store]);

  const importJson = useCallback(async () => {
    try {
      const data = await pickBackupJson();
      if (!data) return;
      Alert.alert('Import backup?', 'REPLACE wipes current shop data and restores the file exactly (then re-derives quantities from its ledger). MERGE keeps current data and upserts file records by ID.', [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Merge', onPress: () => void (async () => {
            setBusy('imp');
            try {
              const { counts } = await importAllData(data, 'merge');
              store.bump();
              await store.refreshSyncStatus();
              store.toast(`Merged ✓ items:${counts.items || 0} invoices:${counts.invoices || 0}`);
            } catch (e:any) { store.toast(e?.message || 'Import failed'); }
            finally { setBusy(''); }
          })(),
        },
        {
          text: 'Replace all', style: 'destructive', onPress: () => void (async () => {
            setBusy('imp');
            try {
              const { counts } = await importAllData(data, 'replace');
              store.bump();
              await store.refreshSyncStatus();
              store.toast(`Restored ✓ items:${counts.items || 0} invoices:${counts.invoices || 0} customers:${counts.customers || 0}`);
            } catch (e:any) { store.toast(e?.message || 'Import failed'); }
            finally { setBusy(''); }
          })(),
        },
      ]);
    } catch (e:any) {
      store.toast(e?.message || 'That file is not a Hashmi backup');
    }
  }, [store]);

  const exportCsv = useCallback(async () => {
    setBusy('csv');
    try {
      const data = await exportAllData();
      const tableData: any[] = data.tables[csvTable] || [];
      const headers = BACKUP_TABLES[csvTable];
      const rows = tableData.map((r) => headers.map((h) => r[h] ?? ''));
      const csv = rowsToCsv(headers, rows);
      const uri = await writeExportFile(`hashmi-${csvTable}-${todayKey()}.csv`, csv);
      const ok = await shareFile(uri, `Hashmi ${csvTable} CSV`, 'text/csv');
      if (!ok) store.toast('Sharing unavailable on this device');
      else store.toast(`Exported ${rows.length} ${csvTable} rows`);
    } catch (e:any) {
      store.toast(e?.message || 'CSV export failed');
    } finally { setBusy(''); }
  }, [csvTable, store]);

  const importCsv = useCallback(async () => {
    try {
      const rows = await pickCsvRows();
      if (!rows) return;
      if (!rows.length) { store.toast('No data rows found in that CSV'); return; }
      setBusy('csvimp');
      const n = await importCsvRows(csvTable, rows, store.user?.name || 'Owner');
      store.bump();
      store.toast(`CSV import ✓ ${n} ${csvTable} row(s) applied`);
    } catch (e:any) {
      store.toast(e?.message || 'CSV import failed');
    } finally { setBusy(''); }
  }, [csvTable, store]);



  const [queueRetryBusy, setQueueRetryBusy] = useState(false);
  const [queueTick, setQueueTick] = useState(0);

  // Barcode lookups are keyless now: the free APIs are configured in the app
  // (lookup.ts FREE_BARCODE_APIS + app.json) — no user key field remains.

  // (Catalogue sync toggle removed in v1.2.1: the catalogue is device-local
  // reference data and never syncs — see the PART CATALOG section below.)

  const confirmClearCatalog = useCallback(() => {
    Alert.alert('Clear the whole catalog?', 'Every saved catalog entry on this device is deleted (and the deletions sync to the other phone). Stock parts and bills are NOT touched.', [
      { text: 'Keep catalog', style: 'cancel' },
      {
        text: 'Clear catalog', style: 'destructive',
        onPress: () => void (async () => {
          const n = await clearCatalog().catch(() => 0);
          setQueueTick((t) => t + 1);
          store.bump();
          store.toast(`Catalog cleared (${n} entries)`);
        })(),
      },
    ]);
  }, [store]);

  const doClearLookupCache = useCallback(async () => {
    await clearLookupCache();
    setQueueTick((t) => t + 1);
    store.toast('Lookup cache cleared');
  }, [store]);

  const doLookupQueueRetry = useCallback(async () => {
    setQueueRetryBusy(true);
    try {
      const res = await processLookupQueue().catch(() => ({ resolved: 0, remaining: 0 }));
      const pending = (await listQueue().catch(() => [])).length;
      setQueueTick((t) => t + 1);
      store.toast(res.resolved > 0 ? `Queued lookups resolved: ${res.resolved}` : pending > 0 ? `Still queued: ${pending} (check connection)` : 'Nothing queued');
    } finally {
      setQueueRetryBusy(false);
    }
  }, [store]);

  const doClear = useCallback(() => {
    Alert.alert('Clear ALL shop data?', 'All parts, bills, khata, POs, returns and counters are deleted. Shop settings, staff PINs and your owner PIN stay. This cannot be undone — export a JSON backup first if unsure.', [
      { text: 'Keep data', style: 'cancel' },
      {
        text: 'Clear everything', style: 'destructive',
        onPress: () => void (async () => {
          await clearBusinessData();
          store.clearCart();
          store.bump();
          await store.refreshSyncStatus();
          setClearText('');
          store.resetTo('Home', {});
          store.toast('Shop cleared — back to a true ₹0 / 0 parts');
        })(),
      },
    ]);
  }, [store]);

  const syncStateLabel = (() => {
    const st = store.syncStatus;
    if (st.state === 'synced') return `✓ Connected — signed in as ${shopName.trim() || 'your shop'} · backup is on`;
    if (st.state === 'syncing') return 'Syncing now — please wait…';
    if (st.state === 'offline') return `Offline — ${st.pending} change(s) are safe on this phone and will upload when internet returns`;
    if (st.state === 'error') return `Sync error — ${st.message || st.lastError || 'check the Supabase URL / key in this card, then tap Sync Now'}`;
    if (st.state === 'auth-required') return 'Backend is set up — sign in below to turn on backup';
    if (st.state === 'not-configured') return 'Not connected — Hashmi is running fully on this phone (local mode). Add your Supabase URL + key below to turn on cloud backup.';
    return st.pending > 0 ? `${st.pending} change(s) waiting to upload — safe on this phone meanwhile` : 'No changes waiting to upload';
  })();

  return (
    <ScrollView keyboardShouldPersistTaps="handled" style={{ flex: 1, backgroundColor: COLORS.bg }} contentContainerStyle={{ paddingTop: insets.top + 4, paddingBottom: insets.bottom + 86 }}>
      <ScreenHeader title="Settings" subtitle="Shop · UPI · Backend · Backup" onBack={store.goBack} badge={<Sticker text={`v${APP_VERSION}`} variant="lime" />} />
      <View style={{ paddingHorizontal: 16, gap: 14 }}>

        {/* Shop profile */}
        <Section title="SHOP PROFILE">
          <NBInput label="Shop name" value={shopName} onChangeText={setShopName} placeholder="Hashmi Auto Parts" />
          <NBInput label="Owner name" value={ownerName} onChangeText={setOwnerName} placeholder="Shown on the dashboard greeting" />
          <NBInput label="Shop phone / WhatsApp" value={phone} onChangeText={setPhone} placeholder="10-digit mobile" keyboardType="phone-pad" />
          <NBInput label="Address" value={address} onChangeText={setAddress} placeholder="Street, area" />
          <View style={{ flexDirection: 'row', gap: 10 }}>
            <View style={{ flex: 1 }}><NBInput label="City" value={city} onChangeText={setCity} placeholder="Pune" /></View>
            <View style={{ flex: 1 }}><NBInput label="State" value={stateName} onChangeText={setStateName} placeholder="Maharashtra" /></View>
          </View>
          <NBInput label="UPI ID (for QR payments)" value={upiId} onChangeText={setUpiId} placeholder="yourshop@okaxis" autoCapitalize="none" hint="Shows a pay-amount QR on every unpaid invoice + PDF." />
          <NBInput label="Default warehouse / site" value={defaultWarehouse} onChangeText={setDefaultWarehouse} placeholder="Main Shop" hint="Pre-filled on new parts. Locations screen manages the full tree." />
          <NBButton title="Save shop settings ✓" loading={busy === 'shop'} onPress={() => void saveShop()} />
        </Section>

        {/* Language */}
        <Section title="LANGUAGE · भाषा">
          <Segmented
            options={[{ value: 'en', label: 'English' }, { value: 'hi', label: 'हिंदी' }]}
            value={store.lang}
            onChange={(v) => void store.setLanguage(v as Lang).then(() => store.toast(v === 'hi' ? 'भाषा हिंदी कर दी गई ✓' : 'Language set to English ✓'))}
          />
          <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>
            The Hindi toggle translates navigation, buttons and totals across the whole app.
          </Text>
        </Section>

        {/* Backend */}
        <Section title="BACKEND — CLOUD BACKUP (SUPABASE)">
          {/* v1.2.5: one plain-English line + one button into the 4-step wizard.
              The detailed controls below stay for anyone who wants them. */}
          <View style={{
            borderWidth: 1, borderColor: COLORS.borderSoft, borderRadius: 14, padding: 12, gap: 8,
            backgroundColor: store.syncStatus.state === 'not-configured' ? COLORS.white : COLORS.lime,
          }}>
            <Text style={{ fontFamily: F.bodyBlack, fontSize: 13, color: COLORS.black }}>{plainStatus.text}</Text>
            <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>
              Everything is saved on this phone first. Cloud backup just copies it to your own Supabase project so a second phone (or a new phone) gets the same shop.
            </Text>
            <NBButton title="⚙ Set up cloud backup (4 easy steps)" variant="black" onPress={() => store.navigate('SupabaseSetup', {})} />
            {plainStatus.fix !== 'none' && plainStatus.fix !== 'open-setup' ? (
              <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.black }}>
                Suggested: {fixLabel(plainStatus.fix)}
              </Text>
            ) : null}
          </View>
          <View style={{
            borderWidth: 1, borderColor: COLORS.borderSoft, borderRadius: 12, padding: 11,
            backgroundColor: store.syncStatus.state === 'not-configured' ? COLORS.white : COLORS.lime,
          }}>
            <Text style={{ fontFamily: F.bodyBlack, fontSize: 13, color: COLORS.black }}>{syncStateLabel}</Text>
            <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted, marginTop: 3 }}>
              Source: {sbSource}. Local SQLite is always the source of truth — stock quantity syncs via ledger entries only, never by overwriting qty.
            </Text>
          </View>
          <NBInput label="Supabase URL (TODO-FILL until set)" value={sbUrl} onChangeText={setSbUrl} placeholder="https://YOUR-PROJECT.supabase.co" autoCapitalize="none" />
          <NBInput label="Supabase anon key (TODO-FILL until set)" value={sbKey} onChangeText={setSbKey} placeholder="eyJhbGciOi…" autoCapitalize="none" secureTextEntry hint="Or set EXPO_PUBLIC_SUPABASE_URL / EXPO_PUBLIC_SUPABASE_ANON_KEY as EAS secrets. See BACKEND-SETUP.md in the source." />
          <NBInput label="OCR.space API key (optional)" value={ocrKey} onChangeText={setOcrKey} placeholder="Leave blank = shared demo key (rate-limited)" autoCapitalize="none" secureTextEntry hint="Used for supplier-invoice OCR + gallery code reading. Manual entry always works offline." />
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <NBButton title="Test connection" variant="white" loading={backendBusy === 'test'} onPress={() => void doTest()} style={{ flex: 1 }} />
            <NBButton title="Save backend keys" loading={busy === 'shop'} onPress={() => void saveShop()} style={{ flex: 1 }} />
          </View>
          {signedEmail ? (
            <View style={{ gap: 8 }}>
              <Text style={{ fontFamily: F.bodyBlack, fontSize: 13, color: COLORS.black }}>✓ Signed in as {shopName.trim() || signedEmail} — cloud backup is on for this shop</Text>
              <View style={{ flexDirection: 'row', gap: 8 }}>
                <NBButton title="Sync Now" loading={backendBusy === 'sync'} onPress={() => void doSync(false)} style={{ flex: 1 }} />
                <NBButton title="Sign out" variant="black" onPress={() => void (async () => { await signOut(); setSignedEmail(null); store.toast('Signed out — sync paused, local data untouched'); })} style={{ flex: 1 }} textStyle={{ color: COLORS.lime }} />
              </View>
            </View>
          ) : (
            <View style={{ gap: 8 }}>
              <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.black }}>SUPABASE AUTH SIGN-IN (OWNER / STAFF ACCOUNT)</Text>
              <NBInput label="Email" value={email} onChangeText={setEmail} placeholder="you@yourshop.in" autoCapitalize="none" keyboardType="email-address" />
              <NBInput label="Password" value={password} onChangeText={setPassword} placeholder="••••••••" secureTextEntry />
              <NBButton title="Sign in" variant="purple" loading={backendBusy === 'signin'} onPress={() => void doSignIn()} />
              <NBButton title="Create shop account" variant="white" loading={backendBusy === 'signup'} onPress={() => void doSignUp()} />
              <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>
                New shop? Create account signs you in right away when Supabase email confirmation is OFF (BACKEND-SETUP.md). Phone 2 (staff) should sign in with an account the owner linked to this shop — steps in BACKEND-SETUP.md step 6.
              </Text>
            </View>
          )}
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <NBButton title="⟳ Sync Now" loading={backendBusy === 'sync'} onPress={() => void doSync(false)} style={{ flex: 1 }} />
            <NBButton title="☁ Full cloud backup" variant="black" loading={backendBusy === 'backup'} onPress={() => void doSync(true)} textStyle={{ color: COLORS.lime }} style={{ flex: 1 }} />
          </View>
          <NBButton title="☁ Restore / pull from cloud" variant="white" onPress={cloudRestore} />
          {backendMsg ? (
            <Text style={{ fontFamily: F.bodyBold, fontSize: 12, color: COLORS.black }}>{backendMsg}</Text>
          ) : null}
          <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>
            Pending = changes made on this phone that have not uploaded yet: {store.syncStatus.pending}
            {(store.syncStatus.stuck || 0) > 0 ? ` (stuck after repeated failures: ${store.syncStatus.stuck} — Sync Now retries them)` : ''}. They are safe here even offline.
            {' '}{store.syncStatus.signedInEmail ? `Signed in as ${store.syncStatus.signedInEmail}.` : 'Not signed in.'}
            {' '}Last sync: {store.syncStatus.lastSyncAt ? dateTimeFmt(store.syncStatus.lastSyncAt) : 'never'}. Nothing is marked synced until Supabase confirms it — errors stay queued with retry.
            {store.syncStatus.lastError ? ` Last error: ${store.syncStatus.lastError}` : ''}
          </Text>
        </Section>

        {/* Offline catalogue (bundled reference DB) */}
        <Section title="OFFLINE CATALOGUE">
          <View style={{
            borderWidth: 1, borderColor: COLORS.borderSoft, borderRadius: 12, padding: 11,
            backgroundColor: store.catalogueStatus.stage === 'ready' ? COLORS.lime : COLORS.white,
          }}>
            <Text style={{ fontFamily: F.bodyBlack, fontSize: 13, color: COLORS.black }}>
              {store.catalogueStatus.stage === 'ready'
                ? `✓ Ready — ${num(store.catalogueStatus.count)} parts on this phone (works fully offline)`
                : store.catalogueStatus.stage === 'extracting'
                  ? `Preparing… ${Math.round(store.catalogueStatus.progress * 100)}% (one-time setup)`
                  : store.catalogueStatus.stage === 'validating'
                    ? 'Checking catalogue file…'
                    : store.catalogueStatus.stage === 'invalid'
                      ? 'Catalogue file missing/invalid — reinstall the app to restore it'
                      : store.catalogueStatus.stage === 'error'
                        ? `Setup error — ${store.catalogueStatus.error || 'try again below'}`
                        : 'Not prepared yet'}
            </Text>
            <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted, marginTop: 3 }}>
              Reference only — searching it never adds stock. Inventory starts empty; “Add to Inventory” on a catalogue part just prefills the form for you to confirm.
            </Text>
          </View>
          <NBButton
            title={store.catalogueStatus.stage === 'ready' ? '↻ Re-extract catalogue' : '↻ Retry catalogue setup'}
            variant="white"
            onPress={() => { store.catalogueRetry(); store.toast('Catalogue setup restarted'); }}
          />
        </Section>

        {/* Backup */}
        <Section title="BACKUP · JSON / CSV / CLOUD">
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <NBButton title="⬇ Export JSON" loading={busy === 'exp'} onPress={() => void exportJson()} style={{ flex: 1 }} />
            <NBButton title="⬆ Import JSON" variant="black" loading={busy === 'imp'} onPress={() => void importJson()} textStyle={{ color: COLORS.lime }} style={{ flex: 1 }} />
          </View>
          <Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.black, marginTop: 4 }}>CSV TABLE</Text>
          <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
            {(['items', 'customers', 'suppliers'] as CsvTable[]).map((tp) => (
              <Chip key={tp} label={tp} selected={csvTable === tp} onPress={() => setCsvTable(tp)} small />
            ))}
          </View>
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <NBButton title="Export CSV" variant="white" loading={busy === 'csv'} onPress={() => void exportCsv()} style={{ flex: 1 }} />
            <NBButton title="Import CSV" variant="white" loading={busy === 'csvimp'} onPress={() => void importCsv()} style={{ flex: 1 }} />
          </View>
          <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>
            JSON backup carries every table + settings and restores exactly (round-trip tested by re-deriving quantities from the ledger).
            CSV import understands the same headers the CSV export writes (items update by SKU, quantity corrected via ledger ADJUST).
          </Text>
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <NBButton title="☁ Cloud backup now" variant="purple" loading={backendBusy === 'backup'} onPress={() => void doSync(true)} style={{ flex: 1 }} />
            <NBButton title="☁ Restore from cloud" variant="white" onPress={cloudRestore} style={{ flex: 1 }} />
          </View>
        </Section>

        {/* App role — no PIN gate on launch since v1.1.3 */}
        <Section title="APP ROLE">
          <Text style={{ fontFamily: F.body, fontSize: 12, color: COLORS.muted }}>
            {store.isOwner
              ? 'Owner view — purchase prices and earnings visible on this phone.'
              : `Staff view (${store.user?.name || 'Staff'}) — purchase prices hidden.`}
            {' '}There is no PIN when opening the app. Staff PINs only switch this phone between Owner and Staff views (owner manages them in More → Staff & PINs).
          </Text>
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <NBButton title="Owner view" variant="lime" onPress={() => { store.switchToOwner(); store.toast('Owner view ✓'); }} style={{ flex: 1 }} />
            <NBButton title="Staff view →" variant="white" onPress={() => store.navigate('Staff', {})} style={{ flex: 1 }} />
          </View>
        </Section>

        {/* Barcode lookups — free keyless APIs (app-configured), cache, queue */}
        <Section title="BARCODE LOOKUP APIs">
          <Text style={{ fontFamily: F.body, fontSize: 12, color: COLORS.muted }}>
            No key needed: Hashmi looks codes up offline first — your inventory, then the offline catalogue — and only on a miss asks two completely free, keyless APIs (Open Products Facts, then the UPCitemdb free plan), both live-tested on 30 Dec 2026. Results are paced below each free limit and cached on this device. If nothing is found, or a limit is hit, you get an honest message with web links and a manual entry form — nothing is stored until you confirm it in Review.
          </Text>
          <LookupCacheStatus tick={queueTick} />
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <NBButton title="↻ Retry queued lookups" variant="white" loading={queueRetryBusy} onPress={() => void doLookupQueueRetry()} style={{ flex: 1 }} />
            <NBButton title="Clear lookup cache" variant="black" textStyle={{ color: COLORS.lime }} onPress={() => void doClearLookupCache()} style={{ flex: 1 }} />
          </View>
          <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>
            Cached results are labelled with their date. Clearing the cache never touches parts, stock or code→part mappings.
          </Text>
        </Section>

        {/* Offline catalogue (v1.2.6: Part Catalog IS the real catalogue) */}
        <Section title="OFFLINE CATALOGUE">
          <CatalogueStatePanel tick={queueTick} />
          <Text style={{ fontFamily: F.body, fontSize: 12, color: COLORS.muted }}>
            Part Catalog opens the real offline catalogue — the same 1,06,227-part database Search uses. It is reference-only on this
            phone and never syncs to Supabase. Tapping “Add to Inventory” copies ONE part into your stock (you confirm qty and price),
            and only that copy syncs.
          </Text>
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <NBButton title="▦ Open Part Catalog" variant="white" onPress={() => store.navigate('Catalog', {})} style={{ flex: 1 }} />
            <NBButton title="🗑 Clear imported rows" variant="black" textStyle={{ color: COLORS.lime }} onPress={confirmClearCatalog} style={{ flex: 1 }} />
          </View>
          <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>
            “Clear imported rows” only removes reference rows you imported yourself (CSV / supplier list). The bundled catalogue file,
            your stock, bills and code mappings are untouched.
          </Text>
        </Section>

        {/* AI re-rank (v1.2.7): off by default, guarded, honest when the phone
            cannot run it. */}
        <Section title="AI SEARCH RE-RANK (OPTIONAL)">
          <RerankSettingsPanel />
        </Section>

        {/* Danger zone */}
        <Section title="DANGER ZONE">
          <Text style={{ fontFamily: F.body, fontSize: 12, color: COLORS.muted }}>
            Clear test/old shop data back to a true zero (0 parts, ₹0, HSH-0001 again). Settings + PINs remain.
            Type CLEAR and confirm — export a JSON backup first if needed.
          </Text>
          <NBInput label="Type CLEAR to enable" value={clearText} onChangeText={setClearText} placeholder="CLEAR" autoCapitalize="characters" />
          <NBButton title="🗑 Clear all business data" variant="black" disabled={clearText.trim().toUpperCase() !== 'CLEAR'} onPress={doClear} textStyle={{ color: COLORS.white }} />
          <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>
            Shop profile quick-check: {shopName || '—'} · UPI {upiId || 'not set'} · Last sync {store.syncStatus.lastSyncAt ? dateTimeFmt(store.syncStatus.lastSyncAt) : 'never'} · Pending {store.syncStatus.pending}
          </Text>
          <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>
            Hashmi v{APP_VERSION} · {store.lang === 'hi' ? 'स्टॉक स्कैन बिक्री तय' : 'Stock • Scan • Sell • Sorted'} · example amounts seen in design boards are samples only — this install starts empty.
          </Text>
        </Section>
      </View>
    </ScrollView>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <View>
      <Text style={{ fontFamily: F.black, fontSize: 15, color: COLORS.black, marginBottom: 8 }}>{title}</Text>
      <NBCard style={{ gap: 10 }}>{children}</NBCard>
    </View>
  );
}

function LookupCacheStatus({ tick }: { tick: number }) {
  const [text, setText] = useState('Loading lookup cache…');
  useEffect(() => {
    void (async () => {
      try {
        const q = await listQueue().catch(() => []);
        const map = await readCodeMap().catch(() => ({}));
        const mapCount = Object.keys(map || {}).length;
        const qText = q.length ? q.slice(0, 3).map((x) => `${x.code} ×${x.attempts}`).join(', ') : 'none';
        setText(`Queued (offline): ${q.length} (${qText}) · Remembered code→part mappings: ${mapCount}. Cached entries appear as “CACHED · date” in the lookup sheet.`); void getCachedCandidates;
      } catch {
        setText('Lookup cache unavailable on this device.');
      }
    })();
  }, [tick]);
  return (
    <Text style={{ fontFamily: F.body, fontSize: 12, color: COLORS.muted }}>
      {text}
    </Text>
  );
}


function CatalogueStatePanel({ tick }: { tick: number }) {
  const store = useStore();
  const st = store.catalogueStatus;
  const [count, setCount] = useState<number>(st.count || 0);
  useEffect(() => {
    let alive = true;
    void getCatalogueCount().then((n) => { if (alive) setCount(n); }).catch(() => undefined);
    return () => { alive = false; };
  }, [tick, st.count, st.stage]);
  const ready = st.stage === 'ready' && count > 0;
  return (
    <View style={{ gap: 6 }}>
      <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: ready ? COLORS.black : COLORS.red }}>
        {ready ? `Offline catalogue ready · ${num(count)} parts` : st.stage === 'extracting' ? 'Preparing the offline catalogue…' : 'Offline catalogue not installed on this phone'}
      </Text>
      <Text style={{ fontFamily: F.body, fontSize: 12, color: COLORS.muted }}>
        {ready
          ? 'Search, Part Catalog and the vehicle browse all read this same file. Nothing here is seed or sample data.'
          : `The bundled catalogue file is missing or unreadable${st.error ? ` (${st.error})` : ''}. Part Catalog says so honestly instead of showing sample rows — install a real catalogue.db.gz before building the APK.`}
      </Text>
      {!ready ? (
        <NBButton title="↻ Try loading the catalogue again" variant="lime" onPress={() => { void store.catalogueRetry(); }} />
      ) : null}
    </View>
  );
}


/**
 * v1.2.7 AI re-rank settings. Default OFF: while off nothing loads the model.
 * Turning it on is an explicit opt-in; a phone that failed twice is marked
 * "unavailable" and this switch is how the owner clears that.
 */
function RerankSettingsPanel() {
  const [on, setOn] = useState(false);
  const [autoDisabled, setAutoDisabled] = useState(false);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => {
    void Promise.all([
      getSetting(RERANK_SETTING_KEYS.optIn, '0').catch(() => '0'),
      getSetting(RERANK_SETTING_KEYS.autoDisabled, '0').catch(() => '0'),
    ]).then(([optIn, disabled]) => {
      const p = readPersisted(optIn, disabled);
      setOn(p.optedIn);
      setAutoDisabled(p.autoDisabled);
    }).catch(() => undefined);
  }, []);
  useEffect(() => { load(); }, [load]);
  const toggle = useCallback(() => {
    setBusy(true);
    const next = !on;
    const vals = persistedValues({ optedIn: next, autoDisabled: false });
    setEmbeddingsOptIn(next);
    void Promise.all([
      setSetting(RERANK_SETTING_KEYS.optIn, vals.optIn),
      setSetting(RERANK_SETTING_KEYS.autoDisabled, vals.disabled),
    ]).then(() => { setOn(next); setAutoDisabled(false); })
      .catch(() => undefined)
      .finally(() => setBusy(false));
  }, [on]);
  return (
    <View style={{ gap: 8 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <Chip label={on ? '✦ AI re-rank: ON' : 'AI re-rank: off'} selected={on} onPress={busy ? undefined : toggle} />
        <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted, flexShrink: 1 }}>
          {on ? 'Re-orders only the page you are looking at (max 30 parts).' : 'Off keeps search instant and light on any phone.'}
        </Text>
      </View>
      {autoDisabled ? (
        <Text style={{ fontFamily: F.bodyBold, fontSize: 11, color: COLORS.black }}>
          {RERANK_UNAVAILABLE_TEXT}
          {' '}Normal search is unaffected. Tap the switch above to try once more.
        </Text>
      ) : null}
      <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>
        Needs a phone with enough free memory. If the model cannot load, Hashmi turns this off on its own and keeps searching normally —
        it never retries in a loop.
      </Text>
    </View>
  );
}
