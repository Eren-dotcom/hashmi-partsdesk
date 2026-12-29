// Settings — shop/GSTIN/UPI, language, Supabase backend, backup JSON/CSV,
// cloud restore, security, danger zone. Every control does real work.

import { useCallback, useEffect, useState } from 'react';
import { Alert, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Chip, F, NBButton, NBCard, NBInput, ScreenHeader, Segmented, Sticker } from '../components';
import { APP_VERSION, COLORS } from '../constants';
import { useStore } from '../store';
import {
  BACKUP_TABLES, clearBusinessData, countCatalog, clearCatalog, exportAllData, getSetting, importAllData,
  importCsvRows, saveShopSettings, setLastPullMap, setSetting,
  countSeedCatalog, clearSeedCatalog, installSeedCatalog,
} from '../db';
import { dateTimeFmt, num, rowsToCsv, todayKey } from '../format';
import { clearLookupCache, getLookupKeys, saveLookupKeys, listQueue, processLookupQueue, readCodeMap, getCachedCandidates } from '../lookup';
import {
  currentUserEmail, getSupabaseConfig, signIn, signOut, signUp, testConnection,
} from '../supabase';
import { pickBackupJson, pickCsvRows, shareFile, writeExportFile } from '../services';
import type { Lang } from '../i18n';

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


  const [upcKey, setUpcKeyState] = useState('');
  const [ogtKey, setOgtKeyState] = useState('');

  const [queueRetryBusy, setQueueRetryBusy] = useState(false);
  const [queueTick, setQueueTick] = useState(0);

  useEffect(() => {
    void (async () => {
      const keys = await getLookupKeys().catch(() => ({ upcKey: '', gtinKey: '' }));
      setUpcKeyState(keys.upcKey || '');
      setOgtKeyState(keys.gtinKey || '');
    })();
  }, []);

  const doSaveLookupKeys = useCallback(async () => {
    await saveLookupKeys(upcKey.trim(), ogtKey.trim());
    store.toast('Barcode API keys saved');
  }, [upcKey, ogtKey, store]);

  const clearLookupKeys = useCallback(async () => {
    await saveLookupKeys('', '');
    setUpcKeyState('');
    setOgtKeyState('');
    store.toast('Barcode API keys cleared — free/trial limits apply');
  }, [store]);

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
    if (st.state === 'error') return `Sync error — ${st.message || 'check the Supabase URL / key in this card, then tap Sync Now'}`;
    if (st.state === 'auth-required') return 'Backend is set up — sign in below to turn on backup';
    if (st.state === 'not-configured') return 'Not connected — Hashmi is running fully on this phone (local mode). Add your Supabase URL + key below to turn on cloud backup.';
    return st.pending > 0 ? `${st.pending} change(s) waiting to upload — safe on this phone meanwhile` : 'No changes waiting to upload';
  })();

  return (
    <ScrollView keyboardShouldPersistTaps="handled" style={{ flex: 1, backgroundColor: COLORS.bg }} contentContainerStyle={{ paddingTop: insets.top + 4, paddingBottom: 120 }}>
      <ScreenHeader title="Settings" subtitle="Shop · GST · Backend · Backup" onBack={store.goBack} badge={<Sticker text={`v${APP_VERSION}`} variant="lime" />} />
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
          <NBInput label="GSTIN" value={gstin} onChangeText={setGstin} placeholder="22AAAAA0000A1Z5" autoCapitalize="characters" hint="Printed on invoices. GST splits CGST+SGST intra-state, IGST inter-state." />
          <NBInput label="UPI ID (for QR payments)" value={upiId} onChangeText={setUpiId} placeholder="yourshop@okaxis" autoCapitalize="none" hint="Shows a pay-amount QR on every unpaid invoice + PDF." />
          <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.black }}>GST TYPE DEFAULT:</Text>
            <Chip label="Intra · CGST+SGST" selected={intra} onPress={() => setIntra(true)} small />
            <Chip label="Inter · IGST" selected={!intra} onPress={() => setIntra(false)} small />
          </View>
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
          <View style={{
            borderWidth: 3, borderColor: COLORS.black, borderRadius: 12, padding: 11,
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
            borderWidth: 3, borderColor: COLORS.black, borderRadius: 12, padding: 11,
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

        {/* Barcode lookups — API keys, cache, offline queue */}
        <Section title="BARCODE LOOKUP APIs">
          <Text style={{ fontFamily: F.body, fontSize: 12, color: COLORS.muted }}>
            Both keys optional. Without them Hashmi uses the free trial limits (UPCitemdb trial, OpenGTIN free) and label OCR via OCR.space.
            Keys are stored on this device only.
          </Text>
          <NBInput
            label="UPCitemdb API key (paid plans, optional)"
            value={upcKey}
            onChangeText={setUpcKeyState}
            placeholder="Paste user_key — uses /prod/v1"
            secureTextEntry
            autoCapitalize="none"
            autoCorrect={false}
          />
          <NBInput
            label="OpenGTIN API key (optional)"
            value={ogtKey}
            onChangeText={setOgtKeyState}
            placeholder="Paste API key, or leave blank for free"
            secureTextEntry
            autoCapitalize="none"
            autoCorrect={false}
          />
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <NBButton title="Save keys" variant="lime" onPress={() => void doSaveLookupKeys()} style={{ flex: 1 }} />
            <NBButton title="Clear keys" variant="white" onPress={() => void clearLookupKeys()} style={{ flex: 1 }} />
          </View>
          <LookupCacheStatus tick={queueTick} />
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <NBButton title="↻ Retry queued lookups" variant="white" loading={queueRetryBusy} onPress={() => void doLookupQueueRetry()} style={{ flex: 1 }} />
            <NBButton title="Clear lookup cache" variant="black" textStyle={{ color: COLORS.lime }} onPress={() => void doClearLookupCache()} style={{ flex: 1 }} />
          </View>
          <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>
            Cached results are labelled with their date. Clearing the cache never touches parts, stock or code→part mappings.
          </Text>
        </Section>

        {/* Part catalog (Addendum 5) */}
        <Section title="PART CATALOG">
          <CatalogStatus tick={queueTick} />
          <SeedCatalogControls tick={queueTick} />
          <Text style={{ fontFamily: F.body, fontSize: 12, color: COLORS.muted }}>
            The catalog is REFERENCE-ONLY on this device and never syncs to Supabase — counts and search stay separate from your inventory everywhere.
            When you tap “Add to Inventory” on a catalog part, a copy lands in Inventory (you confirm qty/price) and only that copy syncs.
          </Text>
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <NBButton title="▦ Open catalog" variant="white" onPress={() => store.navigate('Catalog', {})} style={{ flex: 1 }} />
            <NBButton title="🗑 Clear catalog" variant="black" textStyle={{ color: COLORS.lime }} onPress={confirmClearCatalog} style={{ flex: 1 }} />
          </View>
          <LinkRateStatus tick={queueTick} />
          <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>
            Clearing removes catalog entries (and syncs the deletions) — stock parts, bills and mappings are untouched.
            Link-fetch limits: at least 3s between fetches, 30s per site.
          </Text>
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
            Shop profile quick-check: {shopName || '—'} · GSTIN {gstin || 'not set'} · UPI {upiId || 'not set'} · Default GST {intra ? 'Intra (CGST+SGST)' : 'Inter (IGST)'} · Last sync {store.syncStatus.lastSyncAt ? dateTimeFmt(store.syncStatus.lastSyncAt) : 'never'} · Pending {store.syncStatus.pending}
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


function SeedCatalogControls({ tick }: { tick: number }) {
  const store = useStore();
  const [count, setCount] = useState<number | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const reload = useCallback(async () => {
    const [c, e] = await Promise.all([countSeedCatalog().catch(() => 0), getSetting('seed_catalog_error', '')]);
    setCount(c); setErr(e || '');
  }, []);
  useEffect(() => { void reload(); }, [tick, reload]);
  const doClear = () => {
    Alert.alert('Clear SEED reference rows?', 'Only seed reference rows are removed — your own catalog imports stay. Seeds will NOT come back on restart; use Re-seed to restore them.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Clear seed rows', style: 'destructive', onPress: () => { void (async () => {
        setBusy(true);
        try { const n = await clearSeedCatalog(); store.toast(`Cleared ${n} seed rows — your own catalog kept`); await reload(); store.bump(); }
        catch (e:any) { store.toast(e?.message || 'Clear seed failed'); }
        finally { setBusy(false); }
      })(); } },
    ]);
  };
  const doReseed = () => { void (async () => {
    setBusy(true);
    try { await installSeedCatalog(true); await reload(); store.toast('Reference seed catalog restored ✓'); store.bump(); }
    catch (e:any) { store.toast(e?.message || 'Re-seed failed'); }
    finally { setBusy(false); }
  })(); };
  return (
    <View style={{ gap: 8 }}>
      <Text style={{ fontFamily: F.body, fontSize: 12, color: COLORS.muted }}>
        {count === null ? 'Seed reference catalog: loading…' : `Seed reference catalog: ${count} reference rows (SEED — generic names, no OEMs/prices; verify fitment before ordering)`}
      </Text>
      {err ? <Text style={{ fontFamily: F.bodyBold, fontSize: 12, color: COLORS.red }}>Seed install error: {err} — tap Re-seed to retry.</Text> : null}
      <View style={{ flexDirection: 'row', gap: 8 }}>
        <NBButton title="🌱 Clear SEED rows only" variant="white" loading={busy} onPress={doClear} style={{ flex: 1 }} />
        <NBButton title="🌱 Re-seed reference" variant="lime" loading={busy} onPress={doReseed} style={{ flex: 1 }} />
      </View>
    </View>
  );
}

function CatalogStatus({ tick }: { tick: number }) {
  const [text, setText] = useState('Loading catalog…');
  useEffect(() => {
    void (async () => {
      try {
        const count = await countCatalog().catch(() => 0);
        setText(`Catalog entries on this device: ${count} · Reference-only — never syncs to Supabase`);
      } catch {
        setText('Catalog status unavailable on this device.');
      }
    })();
  }, [tick]);
  return (
    <Text style={{ fontFamily: F.body, fontSize: 12, color: COLORS.muted }}>
      {text}
    </Text>
  );
}

function LinkRateStatus({ tick }: { tick: number }) {
  const [text, setText] = useState('Link-fetch rate limit: —');
  useEffect(() => {
    void (async () => {
      try {
        const raw = await getSetting('link_fetch_state_v1', '{}');
        const parsed = JSON.parse(raw || '{}');
        const lastGlobal = +parsed.lastGlobalAt || 0;
        const domains = parsed.domains && typeof parsed.domains === 'object' ? Object.keys(parsed.domains) : [];
        const now = Date.now();
        const globalReadyIn = lastGlobal ? Math.max(0, lastGlobal + 3000 - now) : 0;
        const cooling = domains.filter((d) => (+parsed.domains[d] || 0) + 30000 > now);
        setText(
          `Link fetches: last ${lastGlobal ? dateTimeFmt(lastGlobal) : 'never'}` +
          (globalReadyIn > 0 ? ` · next allowed in ${Math.ceil(globalReadyIn / 1000)}s` : ' · ready') +
          (cooling.length ? ` · cooling down: ${cooling.join(', ')}` : ''),
        );
      } catch {
        setText('Link-fetch rate limit: unknown on this device.');
      }
    })();
  }, [tick]);
  return (
    <Text style={{ fontFamily: F.body, fontSize: 12, color: COLORS.muted }}>
      {text}
    </Text>
  );
}

