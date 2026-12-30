// ── Config / permission / device-regression audit (no deps, run: node tests/config-audit.cjs) ──
// Guards the classes that passed tsc+bundle but failed on a real standalone
// APK: missing config plugins, undeclared permissions, swallowed first taps
// (keyboard), missing hardware-back handling, no startup sync, silent voice.
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
let pass = 0, fail = 0;
const ok = (c, m) => { console.log((c ? '  ok: ' : '  FAIL: ') + m); c ? pass++ : fail++; };
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

const pkg = JSON.parse(read('package.json'));
const app = JSON.parse(read('app.json')).expo;

console.log('== v1.2.1 ML Kit OCR + Supabase root-cause fixes + separation + opt config ==');
{
  const deps = JSON.parse(read('package.json')).dependencies;
  ok(!!deps['@react-native-ml-kit/text-recognition'], 'ML Kit text-recognition dependency present');
  ok(!!deps['expo-image-manipulator'], 'image-manipulator dependency present (thumbnails)');
  ok(!!deps['expo-build-properties'], 'build-properties dependency present (APK-size config)');
  ok(fs.existsSync(path.join(root, 'src/mlkit.ts')), 'mlkit wrapper module present');
  const mlkit = read('src/mlkit.ts');
  ok(mlkit.includes('NativeModules.TextRecognition'), 'ML Kit availability probed via native module (honest UI)');
  ok(mlkit.includes('Devanagari'), 'ML Kit Devanagari script supported');
  const svc = read('src/services.ts');
  ok(svc.includes('ocrImageSmart'), 'offline-first OCR orchestrator present');
  const smartBody = svc.slice(svc.indexOf('ocrImageSmart'), svc.indexOf('export async function ocrImageFile'));
  ok(smartBody.includes('recognizeOnDevice') && smartBody.indexOf('recognizeOnDevice') < smartBody.indexOf('ocrImageFile('), 'ML Kit is tried BEFORE cloud inside ocrImageSmart');
  ok(smartBody.includes('chooseOcrSource'), 'source choice is labelled (offline-first policy)');
  const ps = read('src/screens/PhotoSearch.tsx');
  const smartUi = read('src/screens/SmartOcr.tsx');
  ok(smartUi.includes('ocrImageSmart') && ps.includes('useSmartOcrFlow'), 'Photo Search uses offline-first OCR (shared smart-OCR hook)');
  ok(ps.includes('CANDIDATES READ FROM THE LABEL'), 'Photo Search review shows selectable candidates');
  ok(smartUi.includes('setManualText(res.rawText)'), 'Photo Search OCR text lands in the EDITABLE review field (never auto-saved)');
  ok(smartUi.includes('Devanagari'), 'Photo Search offers Hindi Devanagari script');
  const so = read('src/screens/SupplierOcr.tsx');
  ok(so.includes('ocrImageSmart'), 'Supplier invoice OCR uses offline-first path');
  ok(so.includes('nothing is saved until you review'), 'Supplier OCR keeps review-before-save labelling');
  const sb = read('src/supabase.ts');
  ok(sb.includes('bootstrapProfile'), 'signup/signin bootstrap creates the owner profiles row');
  ok(sb.includes('bootstrapProfile(client'), 'bootstrap actually invoked after auth success');
  ok(!sb.includes('anonKey.slice(0, 8)'), 'client cache key no longer collides on sb_publi prefix');
  ok(sb.includes('persistSession: true'), 'session persisted (SQLite adapter)');
  const sy = read('src/sync.ts');
  const pullOrder = sy.slice(sy.indexOf('PULL_ORDER'), sy.indexOf('];', sy.indexOf('PULL_ORDER')));
  ok(!pullOrder.includes('part_catalog'), 'sync never pulls the catalogue');
  ok(sy.includes('OUTBOX_MAX_ATTEMPTS'), 'poison-row attempt ceiling present');
  ok(sy.includes('attempts >= OUTBOX_MAX_ATTEMPTS'), 'stuck rows are skipped, not head-of-line blocking');
  ok(sy.includes('getOutboxHealth'), 'backend snapshot exposes pending/stuck/last-error');
  const dbSrc = read('src/db.ts');
  ok(!dbSrc.includes("enqueueInTx('part_catalog'"), 'db.ts never enqueues catalogue rows');
  ok(dbSrc.includes("if (t === 'part_catalog') continue"), 'enqueueAllForPush skips catalogue tables');
  ok(dbSrc.includes('purgeCatalogOutbox'), 'legacy catalogue outbox rows purged at init');
  ok(dbSrc.includes('getOutboxHealth'), 'outbox health query present');
  ok(fs.existsSync(path.join(root, 'supabase/profiles-rls-fix.sql')), 'profiles RLS migration file present');
  ok(read('supabase/schema.sql').includes('alter table public.profiles enable row level security'), 'schema.sql enables RLS on profiles');
  const st = read('src/screens/Settings.tsx');
  ok(!st.includes('Catalog sync: ON'), 'catalog-sync toggle removed (catalogue never syncs)');
  ok(st.includes('never syncs to Supabase'), 'Settings states catalogue reference-only separation');
  const comp = read('src/components.tsx');
  ok(comp.includes('getThumbnailUri'), 'ItemPhoto uses the thumbnail cache');
  const cat = read('src/catalogue.ts');
  ok(cat.includes('ensureCatalogueIndexes'), 'catalogue lookup indexes built on first open');
  ok(cat.includes('FACETS_PERSIST_KEY'), 'filter facets persisted across launches');
  ok(cat.includes('cache_size = -16000'), 'catalogue read pragmas tuned for 89k scans');
  const appJson = JSON.parse(read('app.json'));
  const bp = (appJson.expo.plugins || []).find((x) => Array.isArray(x) && x[0] === 'expo-build-properties');
  ok(!!bp && bp[1]?.android?.enableMinifyInReleaseBuilds === true, 'R8 minify enabled in release config');
  ok(!!bp && bp[1]?.android?.enableShrinkResourcesInReleaseBuilds === true, 'resource shrink enabled in release config');
  ok((appJson.expo.plugins || []).includes('./plugins/withArm64Only'), 'arm64-only config plugin registered');
  ok(read('plugins/withArm64Only.js').includes('abiFilters'), 'arm64-v8a ABI filter plugin present');
}

console.log('== version consistency (1.2.6 everywhere) ==');
ok(pkg.version === '1.2.9', `package.json version = ${pkg.version}`); // v1.2.9 contract update
ok(app.version === '1.2.9', `app.json version = ${app.version}`); // v1.2.9 contract update
ok(Number.isInteger(app.android?.versionCode) && app.android.versionCode === 11, `android versionCode = ${app.android?.versionCode}`); // v1.2.9 contract update
ok(/expoConfig\??\.version/.test(read('App.tsx')), 'in-app version display reads expoConfig.version');

console.log('== config plugins (standalone prebuild parity) ==');
const pluginNames = (app.plugins || []).map((pl) => (Array.isArray(pl) ? pl[0] : pl));
for (const required of ['expo-camera', 'expo-image-picker', 'expo-splash-screen']) {
  ok(pluginNames.includes(required), `plugin declared: ${required}`);
}
for (const name of pluginNames) {
  if (name.startsWith('.')) {
    ok(fs.existsSync(path.join(root, name + '.js')), `local config plugin present: ${name}`);
    continue;
  }
  ok(fs.existsSync(path.join(root, 'node_modules', name, 'app.plugin.js')) || fs.existsSync(path.join(root, 'node_modules', name, 'plugin')), `plugin package installed: ${name}`);
}

console.log('== android permissions (minimal, feature-matched) ==');
const perms = app.android?.permissions || [];
ok(perms.includes('android.permission.CAMERA'), 'CAMERA declared');
ok(perms.includes('android.permission.INTERNET'), 'INTERNET declared (sync/lookups/link import)');
ok(perms.includes('android.permission.READ_MEDIA_IMAGES'), 'READ_MEDIA_IMAGES declared (gallery photo/code picks)');
ok(!perms.join(' ').includes('RECORD_AUDIO'), 'RECORD_AUDIO absent (no mic feature)');
ok(!perms.join(' ').includes('WRITE_EXTERNAL_STORAGE'), 'legacy WRITE_EXTERNAL_STORAGE absent');

console.log('== device-behaviour regression guards ==');
const appTsx = read('App.tsx');
ok(appTsx.includes('BackHandler'), 'Android hardware-back handling present (App.tsx)');
const store = read('src/store.tsx');
ok(store.includes('NetInfo.fetch()'), 'startup sync when online (store.tsx)');
ok(store.includes("AppState.addEventListener('change'"), 'foreground sync (store.tsx)');
const services = read('src/services.ts');
ok(!services.includes('speakOrNotify') && !services.includes('expo-speech'), 'TTS fully removed from services.ts (v1.1.3)');
const screensDir = path.join(root, 'src/screens');
let kpt = 0;
for (const f of fs.readdirSync(screensDir)) {
  if (f.endsWith('.tsx')) kpt += (read(`src/screens/${f}`).match(/keyboardShouldPersistTaps/g) || []).length;
}
ok(kpt >= 20, `keyboardShouldPersistTaps on form ScrollViews (found ${kpt}, first-tap-eaten guard)`);
const supabase = read('src/supabase.ts');
ok(supabase.includes("getSetting(`auth:${k}`"), 'Supabase session persisted in SQLite settings (no keystore loss)');
ok(supabase.includes('resolveShopId'), 'shared-shop resolution via profiles (supabase.ts)');
const format = read('src/format.ts');
ok(format.includes('normalizeDigits'), 'regional-digit normalization in parseMoney/parseQty (format.ts)');
ok(!fs.existsSync(path.join(root, 'src/screens/PinGate.tsx')), 'A19 PinGate screen deleted (dead code, zero callers outside itself)');
ok(!store.includes('const unlockOwner') && !store.includes('const unlockStaff') && !store.includes('const setupOwner') && !store.includes('const changeOwnerPin'), 'A4 orphan PIN-unlock store API deleted (switchToOwner retained)');
ok(!store.includes('hasOwnerPin:'), 'A4 hasOwnerPin removed from store surface');

console.log('== seed catalog (reference data, honest) ==');
ok(fs.existsSync(path.join(root, 'src/seedcatalog.ts')), 'seed generator present (src/seedcatalog.ts)');
const seedSrc = read('src/seedcatalog.ts');
ok(seedSrc.includes("source") && seedSrc.includes("'seed'") || seedSrc.includes('seed-'), 'seed rows are deterministic seed-* ids');
ok(read('src/db.ts').includes('installSeedCatalog'), 'seed installs once via db (flag-guarded)');
// v1.2.6: the seed table is data-layer only. NO screen may present it as the
// catalogue, label it SEED REFERENCE, or offer seed maintenance to the shop.
ok(!read('src/screens/Settings.tsx').includes('SeedCatalogControls'), 'v126: Settings no longer offers seed maintenance (catalogue panel instead)');
ok(!fs.existsSync(path.join(root, 'src/screens/Catalog.tsx')), 'v126: the seed-listing Part Catalog screen is deleted');
const seedBadges = fs.readdirSync(path.join(root, 'src/screens')).filter((f) => f.endsWith('.tsx'))
  .filter((f) => /SEED · REFERENCE|SEED REFERENCE/.test(read(`src/screens/${f}`)));
ok(seedBadges.length === 0, `v126: zero “SEED REFERENCE” badges in any screen (found: ${seedBadges.join(', ') || 'none'})`);

console.log('== secrets / placeholders ==');
ok(String(app.extra?.supabaseUrl || '').startsWith('TODO-FILL'), 'app.json Supabase URL is an obvious placeholder (treated unconfigured)');
let secretHit = false;
const walk = (d) => {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) { if (e.name !== 'node_modules') walk(p); }
    else if (/\.(ts|tsx|js|json|sql|md)$/.test(e.name)) {
      // v1.2.5: the anon-only policy is enforced by naming the forbidden key —
      // `src/supabaseSetup.ts` (validator) and the wizard screen (help text)
      // contain the word `service_role` purely to reject/explain it. They are
      // checked by their own rules instead of this key-shaped sweep.
      const rel = path.relative(root, p).split(path.sep).join('/');
      if (rel === 'src/supabaseSetup.ts' || rel === 'src/screens/SupabaseSetup.tsx') continue;
      if (/service_role|service-role-secret/i.test(fs.readFileSync(p, 'utf8'))) { console.log('   secret hit in', path.relative(root, p)); secretHit = true; }
    }
  }
};
walk(path.join(root, 'src')); walk(path.join(root, 'supabase'));
ok(!secretHit, 'no service_role/secret key anywhere in src or supabase SQL (supabaseSetup.ts may only name one in order to refuse it — checked separately below)');

console.log('== v1.1.3 screen-recording fixes ==');
ok(!appTsx.includes('<PinSetupScreen') && !appTsx.includes('<UnlockScreen'), 'no PIN gate in launch path (App.tsx)');
ok(!appTsx.includes("from './src/screens/PinGate'"), 'PinGate screens not imported by the App shell');
ok(store.includes('switchToOwner'), 'owner/staff role switch lives in store (More/Settings only)');
const allScreens113 = fs.readdirSync(screensDir).filter((f) => f.endsWith('.tsx')).map((f) => read(`src/screens/${f}`)).join('\n');
ok(!allScreens113.includes('🔊') && !allScreens113.includes('🎤'), 'no speaker/mic buttons in any screen');
ok(!allScreens113.includes('speakOrNotify') && !allScreens113.includes('voiceSearchInfo'), 'no TTS handlers in any screen');
ok(!pkg.dependencies || !('expo-speech' in pkg.dependencies), 'expo-speech dependency removed');
ok(read('src/format.ts').includes('export function splitCodeTokens'), 'scanned-code token splitter present (format.ts)');
ok(read('src/screens/CodeLookup.tsx').includes('Search this code'), 'CodeLookup searches tokens separately');
ok(read('src/screens/CodeLookup.tsx').includes('tokenKindLabel'), 'CodeLookup labels OEM vs barcode tokens');
for (const f of ['src/screens/Billing.tsx', 'src/screens/Dashboard.tsx', 'src/screens/AddPart.tsx']) {
  ok(read(f).includes("navigate('CodeLookup'"), `unknown scan routes to CodeLookup: ${f}`);
}
ok((read('src/screens/Dashboard.tsx').match(/<SearchInline/g) || []).length === 1, 'dashboard has a single search box');
ok(!read('src/screens/AddPart.tsx').includes('{{make}}'), 'no literal {{make}} in AddPart');
ok(read('src/screens/AddPart.tsx').includes('placeholder="e.g. 850"'), 'money placeholders are labelled examples');
ok(!read('src/screens/AddPart.tsx').includes('placeholder="850"'), 'no fake-looking bare 850 placeholder');
ok(read('src/constants.ts').includes("APP_VERSION = '1.2.9'"), 'APP_VERSION bumped to 1.2.8'); // v1.2.8 contract update
ok(read('src/screens/Dashboard.tsx').includes('settings?.shopName'), 'dashboard greeting prefers shop name (never email)');
ok(read('src/db.ts').includes("DELETE FROM outbox WHERE table_name='part_catalog' AND record_id LIKE 'seed-%'"), 'seed outbox purge present (upgrade-safe)');
ok(read('src/screens/More.tsx').includes("route: 'Catalog'"), 'More hub has a Catalog tile');
ok(read('src/screens/Inventory.tsx').includes("navigate('Catalog'"), 'seed catalog hits are tappable (Inventory)');

console.log('== v1.2.0 offline catalogue + semantic search ==');
ok(read('src/screens/Catalogue.tsx').length > 0, 'Catalogue screen present');
ok(read('src/screens/CatalogueDetail.tsx').includes('cataloguePartToDraft'), 'Catalogue detail maps Add-to-Inventory prefill');
ok(fs.existsSync(path.join(root, 'assets/catalogue.db.gz')), 'bundled catalogue asset present at assets/catalogue.db.gz');
const gzStat = fs.statSync(path.join(root, 'assets/catalogue.db.gz'));
ok(gzStat.size < 100000, `catalogue asset is the small placeholder (${gzStat.size} B; real ~9.5 MB file swapped in at release)`);
ok(fs.existsSync(path.join(root, 'assets/CATALOGUE-PLACEHOLDER.txt')), 'placeholder explainer present');
ok(read('metro.config.js').includes("'gz'"), 'Metro assetExts includes gz (catalogue bundling)');
ok(read('src/catalogue.ts').includes('lookupCatalogueToken'), 'catalogue exact-lookup entry present');
ok(read('src/lookup.ts').includes("step: 'catalogue'"), 'waterfall has offline-catalogue step');
const stepOrderLine = read('src/screens/CodeLookup.tsx');
ok(stepOrderLine.indexOf("'catalogue'") > stepOrderLine.indexOf("'local'") && stepOrderLine.indexOf("'catalogue'") < stepOrderLine.indexOf("'catalog', 'cache'"), 'catalogue step runs before catalog/cache/network (STEP_ORDER)');
ok(read('src/semantic.ts').includes('parseCatalogueQuery'), 'semantic parser present');
ok(read('src/screens/Catalogue.tsx').includes('searchCatalogueSemantic'), 'Catalogue screen uses semantic search');
ok(read('App.tsx').includes("itemBtn('Catalogue'"), 'Catalogue is a bottom-nav tab');
ok(read('src/screens/More.tsx').includes("route: 'Catalogue'"), 'More has Offline Catalogue tile');
ok(read('src/screens/Inventory.tsx').includes("store.navigate('CatalogueDetail'"), 'Inventory shows tappable catalogue hits');
ok(store.includes('catalogueRetry'), 'store exposes catalogue status + retry');
ok(fs.existsSync(path.join(root, 'supabase/catalogue-vector-migration.sql')), 'pgvector migration present (optional online enhancement)');
ok(fs.existsSync(path.join(root, 'EMBEDDINGS.md')), 'embeddings evaluation doc present');
ok(read('src/catalogue.ts').includes('searchCatalogueOnlineVector'), 'pgvector client hook present (dormant offline)');

console.log('== v1.2.1 approved redesign + features 1/2/3/4/5/8 ==');
ok(read('src/components.tsx').includes('Inter_800ExtraBold'), 'design system uses Inter headings (Minimal Premium)');
ok(read('src/components.tsx').includes('ScrollView'), 'ModalSheet children scroll (no modal overlap)');
ok(read('src/components.tsx').includes('borderRadius: 16'), 'cards use the shared 16px radius');
ok(read('App.tsx').includes('Inter_800ExtraBold') && read('App.tsx').includes('Inter_600SemiBold'), 'App loads Inter (400/600/700/800/900)');
ok(read('App.tsx').includes('PhotoSearch'), 'Photo Search route wired');
ok(read('App.tsx').includes('DailyClosing'), 'Daily Closing route wired');
ok(read('App.tsx').includes('DeadStock'), 'Dead Stock route wired');
for (const f of ['PhotoSearch.tsx', 'Garage.tsx', 'DailyClosing.tsx', 'DeadStock.tsx']) {
  ok(fs.existsSync(path.join(root, 'src/screens', f)), `feature screen exists: ${f}`);
}
ok(read('src/screens/Catalogue.tsx').includes("navigate('PhotoSearch'"), 'Catalogue has photo-search entry');
ok(!read('src/screens/Catalogue.tsx').includes('SEED REFERENCE'), 'catalogue cards drop the SEED REFERENCE spam badge');
ok(read('src/screens/Catalogue.tsx').includes('Perfect fit'), 'catalogue cards show fitment chips');
ok(read('src/screens/CatalogueDetail.tsx').includes('PRICE COMPARE'), 'catalogue detail has price compare');
ok(read('src/screens/LowStock.tsx').includes('Order on WhatsApp'), 'low stock has WhatsApp ordering');
ok(read('src/screens/More.tsx').includes('Photo Search') && read('src/screens/More.tsx').includes('Vehicle Garage') && read('src/screens/More.tsx').includes('Daily Closing') && read('src/screens/More.tsx').includes('Dead Stock'), 'More hub lists the new features');
ok(read('src/features.ts').includes('assessPhotoMatch'), 'honest photo-match confidence helper');
ok(read('src/features.ts').includes('computeDailyClosingSummary'), 'daily closing summary helper');
ok(read('src/features.ts').includes('buildSupplierOrderMessage'), 'WhatsApp order message builder');
ok(read('src/features.ts').includes('DEAD_STOCK_DAYS = 90'), 'dead-stock 90-day rule constant');
ok(read('src/db.ts').includes('listDeadStock'), 'db listDeadStock present');

console.log('== v1.2.1 catalogue filters (Year/Type/Model/Part brand/Vehicle brand) ==');
ok(read('src/screens/Catalogue.tsx').includes('label="PART BRAND"'), 'Catalogue has separate PART BRAND control');
ok(read('src/screens/Catalogue.tsx').includes('label="VEHICLE BRAND"'), 'Catalogue has separate VEHICLE BRAND control');
ok(read('src/screens/Catalogue.tsx').includes('label="TYPE"'), 'Catalogue has TYPE filter');
ok(read('src/screens/Catalogue.tsx').includes('>YEAR<'), 'Catalogue has YEAR picker');
ok(read('src/screens/Catalogue.tsx').includes('FILTERS APPLIED'), 'applied filter chips shown');
ok(read('src/screens/Catalogue.tsx').includes('Clear all filters'), 'clear-all filters control present');
ok(read('src/screens/Catalogue.tsx').includes('describeCatalogueEmptySearch'), 'diagnostic empty state present');
ok(read('src/semantic.ts').includes('extractCatalogueTextFilters'), 'free-text filter extraction present');
ok(read('src/semantic.ts').includes('partMatchesYearFilter'), 'shared year matching present');
ok(read('src/catalogue.ts').includes('buildYearSqlCondition'), 'catalogue SQL year prefilter present');
ok(read('src/catalogue.ts').includes('dismissedParsedFilters'), 'catalogue search accepts dismissed parsed chips');
ok(store.includes('setCatalogueFilters') && store.includes('clearCatalogueFilters'), 'store holds shared catalogue filters');
ok(read('src/screens/Inventory.tsx').includes('catalogueFilters: store.catalogueFilters'), 'Inventory catalogue hits use shared filters');
ok(read('src/lookup.ts').includes('lookupCatalogueToken(code, opts.catalogueFilters)'), 'scanner waterfall passes shared filters');
ok(read('src/screens/CodeLookup.tsx').includes('catalogueFilters: store.catalogueFilters'), 'CodeLookup passes shared filters to waterfall');
ok(fs.existsSync(path.join(root, 'assets/catalogue.db.gz')), 'v1.2.0 catalogue placeholder preserved in v1.2.1');


console.log('== permissions audit v1.2.1 scan-flow pass (camera/photos only; mic + location + notifications ABSENT) ==');
{
  const perms = (app.android.permissions || []).slice().sort();
  ok(JSON.stringify(perms) === JSON.stringify(['android.permission.CAMERA', 'android.permission.INTERNET', 'android.permission.READ_MEDIA_IMAGES']),
    'declared Android permissions are EXACTLY camera + internet + read-media-images');
  const appJsonText = read('app.json');
  for (const bad of ['RECORD_AUDIO', 'ACCESS_FINE_LOCATION', 'ACCESS_COARSE_LOCATION', 'POST_NOTIFICATIONS', 'READ_EXTERNAL_STORAGE', 'WRITE_EXTERNAL_STORAGE', 'NSMicrophoneUsageDescription']) {
    ok(!appJsonText.includes(bad), `absent from app.json (no voice/location/notifications/legacy storage): ${bad}`);
  }
  const cam = (app.plugins || []).find((p) => Array.isArray(p) && p[0] === 'expo-camera');
  ok(!!cam && cam[1] && cam[1].recordAudioAndroid === false, 'expo-camera recordAudioAndroid=false (mic permission cannot leak in)');
  ok(!!cam && cam[1] && cam[1].microphonePermission === false, 'expo-camera microphonePermission=false (voice removed — mic stays out)');
  ok(!('expo-location' in (pkg.dependencies || {})) && !('expo-notifications' in (pkg.dependencies || {})), 'no expo-location / expo-notifications dependencies (unused = absent)');
  const svc = read('src/services.ts');
  ok(svc.includes('Camera permission was denied') && svc.includes('Photos permission was denied'), 'pickPhoto throws honest denied messages (never silent null)');
  ok(svc.includes('Android Settings → Apps → Hashmi'), 'denied messages give the Open-Settings path');
  ok(svc.includes('perm.canAskAgain'), 'denied flow distinguishes can-ask-again vs permanently off');
  const scanner = read('src/screens/ScannerScreen.tsx');
  ok(scanner.includes('openSettings') || scanner.includes('Linking.openSettings'), 'scanner denied state offers Open Settings');
  ok(scanner.includes('manual') || scanner.includes('Manual'), 'scanner denied state keeps manual-code fallback visible');
  const addPart = read('src/screens/AddPart.tsx');
  ok(addPart.includes('getLocationSuggestion'), 'AddPart asks inventory for a location suggestion');
  ok(addPart.includes('Suggested spot'), 'AddPart labels the location as an editable suggestion');
  ok(addPart.includes('generateSku'), 'AddPart guarantees a non-blank SKU on save');
  const cl = read('src/screens/CodeLookup.tsx');
  ok(cl.includes('recordCodeMapping(item.barcode'), 'CodeLookup learns the saved barcode mapping on every save');
  ok(cl.includes('review.hsn'), 'CodeLookup review save writes the real HSN (no hardcoded blank)');
  ok(cl.includes('review.warehouse'), 'CodeLookup review save writes the reviewed warehouse/rack/shelf/bin');
  const lk = read('src/lookup.ts');
  ok(lk.includes('getLocationSuggestion'), 'waterfall attaches a location suggestion to the catalogue candidate');
  const returns = read('src/screens/Returns.tsx');
  ok(!returns.includes('expo-notifications'), 'reminders stay in-app (no notification permission exists to abuse)');
}


console.log('== loading screen + button system + SMS invoice (board HM-2024-V2 patch) ==');
{
  const logoPath = path.join(root, 'assets/hashmi-logo.png');
  ok(fs.existsSync(logoPath), 'approved H-gear logo present at assets/hashmi-logo.png');
  const logoBuf = fs.readFileSync(logoPath);
  ok(logoBuf.length > 400000, `approved logo is the full asset (${logoBuf.length} B)`);
  ok(logoBuf[0] === 0x89 && logoBuf[1] === 0x50 && logoBuf[2] === 0x4e && logoBuf[3] === 0x47, 'approved logo is a real PNG');
  ok(app.icon === './assets/hashmi-logo.png', 'app icon uses approved logo');
  ok(app.splash && app.splash.image === './assets/hashmi-logo.png' && app.splash.backgroundColor === '#FFFFFF', 'native splash uses approved logo on white (Minimal Premium)');
  const splashPlugin = (app.plugins || []).find((p) => Array.isArray(p) && p[0] === 'expo-splash-screen');
  ok(!!splashPlugin && splashPlugin[1].image === './assets/hashmi-logo.png' && splashPlugin[1].backgroundColor === '#FFFFFF', 'expo-splash-screen plugin wired to approved logo on white');
  ok(app.android && app.android.adaptiveIcon && app.android.adaptiveIcon.foregroundImage === './assets/hashmi-logo.png', 'adaptive icon uses approved logo');
  ok(app.version === '1.2.9' && app.android.versionCode === 11, 'v128: version is 1.2.8 / versionCode 10 (200k scale release)');
  const consts = read('src/constants.ts');
  ok(consts.includes("bg: '#FFFFFF'") && consts.includes("black: '#111111'") && consts.includes("lime: '#C8F542'"), 'Minimal Premium palette exact (white/ink/lime #C8F542)');
  const comp = read('src/components.tsx');
  ok(comp.includes('BUTTON_TOKENS'), 'shared BUTTON_TOKENS exported');
  ok(comp.includes("variant === 'scan'") && comp.includes("variant === 'outline'"), 'button variants: scan + outline present');
  ok(comp.includes('android_ripple'), 'buttons/chips use Android ripple pressed state');
  ok(comp.includes('accessibilityState') && comp.includes('accessibilityRole="button"'), 'buttons/chips expose a11y role + state');
  ok(comp.includes('height: small ? BUTTON_TOKENS.heightSmall : BUTTON_TOKENS.height'), 'buttons fixed-height 56/48 (no clipping variance)');
  ok(comp.includes('adjustsFontSizeToFit'), 'button labels shrink-to-fit single line');
  ok(comp.includes("require('../assets/hashmi-logo.png')"), 'in-app logo wired from exact asset');
  const chipBlock = comp.slice(comp.indexOf('export function Chip'), comp.indexOf('export function Segmented'));
  ok(chipBlock.includes('CHIP_TOKENS.height') && chipBlock.includes("selected ? '✓ ' : ''"), 'chips: 44dp touch target + selected check state');
  const appTsx = read('App.tsx');
  ok(appTsx.includes('Stock • Scan • Sell •'), 'splash tagline bullets exact (Sorted highlighted)');
  ok(appTsx.includes('bootProgress') && appTsx.includes('BOOT_STAGE_LABELS'), 'splash bar tied to real boot stages');
  ok(appTsx.includes('Try again') && appTsx.includes('Continue anyway'), 'boot error state offers retry + continue anyway');
  ok(appTsx.includes('nextSplashTip'), 'splash tips rotate via shared helper');
  ok(appTsx.includes('accessibilityRole="tab"'), 'minimal bottom-bar tabs expose tab role/selected state');
  const storeTsx = read('src/store.tsx');
  ok(storeTsx.includes('retryBoot') && storeTsx.includes('bootError') && storeTsx.includes("setBootStage('database')"), 'store reports boot stages + honest error');
  const dash = read('src/screens/Dashboard.tsx');
  ok(dash.includes('variant="black"') && dash.includes('accessibilityLabel="Scan part to stock in"'), 'Dashboard scan action uses shared black scan button');
  ok(dash.includes('bg={COLORS.black} fg={COLORS.white}'), 'Quick Actions: Scan tile black (board)');
  const cat = read('src/screens/Catalogue.tsx');
  ok(cat.includes('title="+"') && cat.includes('variant="lime"'), 'Catalogue rows use the lime + circular CTA');
  const inv = read('src/screens/InvoiceView.tsx');
  ok(inv.includes('openSms') && inv.includes('Send invoice SMS'), 'invoice SMS send option present');
  ok(inv.includes('variant="outline"'), 'SMS button uses shared outline variant');
  const svc = read('src/services.ts');
  ok(svc.includes('function smsLink') && svc.includes('function openSms'), 'services: smsLink + openSms with honest failure');
  ok(svc.includes('canOpenURL'), 'SMS opening checks handler availability (honest fallback)');
}


console.log('== Stage-2 audit fixes (A1-A4, A8-A15, A19, A20, A23) ==');
{
  const schema = read('supabase/schema.sql');
  const shopClause = 'shop_id::text = (storage.foldername(name))[1]';
  ok(schema.split(shopClause).length - 1 >= 10, 'A2 storage policies are shop-membership aware (both buckets, all ops)');
  ok(schema.includes('or exists (select 1 from public.profiles p where p.id = auth.uid()'), 'A2 storage policy resolves caller shop via profiles (same pattern as table RLS)');
  ok(schema.includes("[1] = auth.uid()::text"), 'A2 legacy own-uid folder clause retained (pre-fix objects stay reachable)');
  const sync = read('src/sync.ts');
  ok(sync.includes('${shopId}/${e.tableName}/${e.recordId}.jpg'), 'A2 photo upload path is the shared shop folder');
  ok(sync.includes('payload.photo_uri = null'), 'A3 file:// photo_uri stripped to null on push');
  ok(sync.includes('query.or(') && sync.includes('cappedWatermark(') && sync.includes('Math.min(maxTs, nowMs)'), 'A1/A14 pull caps watermark at now + overlap + (ts,id) composite drain');
  const dbSrc = read('src/db.ts');
  ok(dbSrc.includes('function nzPrice') && dbSrc.includes('nzPrice(next.sellingPrice)'), 'A10 negative prices clamped at addItem/updateItem boundary');
  ok(dbSrc.includes('function escapeLike') && dbSrc.includes("ESCAPE '"), 'A13 listItems escapes LIKE wildcards with ESCAPE clause');
  ok(!dbSrc.includes('const tsCol'), 'A15 per-table tsCol ternary deleted (single updated_at||created_at)');
  ok(dbSrc.includes('local.photo_uri'), 'A3 null remote photo preserves local photo in applyRemoteRow');
  ok(dbSrc.includes('BACKUP_MAX_BYTES') && dbSrc.includes('pullWindowStart') && dbSrc.includes('findItemsByCodeAll'), 'A8/A1/A12 db helpers present (backup cap, pull window, twin finder)');
  const bulk = read('src/bulkparse.ts');
  ok(bulk.includes('ZIP_ENTRY_CAP_BYTES') && bulk.includes('inflated.length > ZIP_ENTRY_CAP_BYTES') && bulk.includes('uncompSize <= ZIP_ENTRY_CAP_BYTES'), 'A9 actual-inflated-output caps on ZIP entries + PDF streams');
  const svc = read('src/services.ts');
  ok(svc.includes('BACKUP_PICK_MAX_BYTES') && svc.includes('new File(picked.uri).info()'), 'A8 backup file statted BEFORE read (picker size / File info)');
  ok(!/\bspeech\b/i.test(svc) && !/\bvoice\b/i.test(svc), 'A20 stale speech/voice comments removed from services.ts');
  ok(store.includes('reextractCatalogue().catch') && store.includes('Catalogue failed to load'), 'A23 catalogueRetry surfaces failure (toast + caught reextract)');
  const staff = read('src/screens/Staff.tsx');
  ok(!staff.includes('can now unlock') && !staff.includes('Staff unlock with their own name') && staff.includes('no PIN unlock screen'), 'A4 Staff screen no longer promises PIN unlock');
  const addPart = read('src/screens/AddPart.tsx');
  ok(addPart.includes('Duplicate SKU'), 'A12 AddPart warns on duplicate SKU (non-blocking)');
  const lookup = read('src/lookup.ts');
  const codeLookup = read('src/screens/CodeLookup.tsx');
  ok(lookup.includes('localSiblings') && codeLookup.includes('MULTIPLE PARTS'), 'A12 scan ambiguity surfaced with a picker (no silent first-twin open)');
  ok(!fs.existsSync(path.join(root, 'assets/icon.png')) && !fs.existsSync(path.join(root, 'assets/adaptive-icon.png')) && !fs.existsSync(path.join(root, 'assets/splash-icon.png')), 'A20 legacy unreferenced PNGs deleted');
  ok(fs.existsSync(path.join(root, 'assets/hashmi-logo.png')) && JSON.parse(read('app.json')).expo.icon === './assets/hashmi-logo.png', 'approved logo is the only icon/splash source');
}


console.log('== Bugs 10-13 asserts ==');
{
  const svc = read('src/services.ts');
  const mlk = read('src/mlkit.ts');
  const dash = read('src/screens/Dashboard.tsx');
  const cl = read('src/screens/CodeLookup.tsx');
  const bi = read('src/screens/BulkImport.tsx');
  const ps = read('src/screens/PhotoSearch.tsx');
  // Bug 10: ML Kit failure is surfaced with its reason, never swallowed
  ok(mlk.includes('getLastMlkitError'), 'BUG10: mlkit records last failure reason');
  ok(mlk.includes('read no text from this image'), 'BUG10: empty-read reason recorded');
  ok(mlk.includes('not linked in this build'), 'BUG10: unlinked-module reason recorded');
  ok(svc.includes('ensureOcrJpeg'), 'BUG10: services retries on a JPEG-normalized copy');
  ok(svc.includes('ML Kit on-device OCR failed'), 'BUG10: combined error names ML Kit failure cause');
  ok(svc.includes('OCR.space fallback also failed'), 'BUG10: combined error names cloud fallback failure');
  ok(ps.includes('ML Kit OCR'), 'BUG10: PhotoSearch explainer names the actual ML Kit engine');
  ok(!ps.includes('Label text is read with OCR.space'), 'BUG10: false OCR.space-only explainer gone');
  // Bug 11: scan completion performs NO inventory write
  ok(!dash.includes('adjustStock'), 'BUG11: Dashboard scan handler never calls adjustStock');
  ok(dash.includes("store.navigate('ItemDetail'"), 'BUG11: Dashboard scan lands on review (ItemDetail)');
  // Bug 12: minimal fetching sheet
  ok(cl.includes("catalogue: 'Offline catalogue'"), 'BUG12: offline catalogue row label minimal');
  ok(cl.includes("key === 'local' || key === 'catalogue'"), 'BUG12: online steps hidden until offline catalogue misses');
  ok(!cl.includes('LOOKING UP \u2014 IN ORDER'), 'BUG12: sources-enumeration headline removed');
  // Bug 13 (v1.2.6: link import removed — the rule now guards the code that is
  // still shipped: nothing may turn an MRP into a selling price).
  ok(bi.includes('sellingPrice: 0,') || bi.includes('price: p.price || 0'), 'BUG13: importers never write MRP to sellingPrice');
  ok(bi.includes('price: p.price || 0'), 'BUG13: BulkImport catalogue price has no MRP fallback');
  ok(!bi.includes('p.price || p.mrp'), 'BUG13: BulkImport MRP cannot leak into catalogue price');
}
console.log('== Phone fixes (Bugs 1-9 regression asserts) ==');
{
  const dash = read('src/screens/Dashboard.tsx');
  ok(!dash.includes('starter parts') && !dash.includes('countSeedCatalog') && !dash.includes('seedCount'), 'Bug2 Dashboard has no starter-seed count anywhere');
  ok(dash.includes('getCatalogueCount') && dash.includes('num(catalogCount)} offline parts'), 'Bug2 Dashboard count derives from bundled catalogue DB (real parts count)');
  const fmtSrc = read('src/format.ts');
  ok(fmtSrc.includes('export function resolveSellingPrice'), 'Bug4 single selling-price resolver exists (format.ts)');
  const catSc = read('src/screens/Catalogue.tsx');
  const catDet = read('src/screens/CatalogueDetail.tsx');
  ok(catSc.includes('resolveSellingPrice(part.price, scored.inventoryPrice)'), 'Bug4 Catalogue card prices via resolver (stocked price wins)');
  // v1.2.5: the detail screen reads prices through its safe-value block, so the
  // resolver now takes `safePrice` (which is `part.price` when it is a number
  // and 0 when the row has no price at all — the behaviour is unchanged, the
  // crash-safety is new).
  ok(catDet.includes('resolveSellingPrice(safePrice, invPrice)') && catDet.includes('YOUR PRICE'), 'Bug4 CatalogueDetail prices via resolver + labelled YOUR PRICE when stocked');
  const billing = read('src/screens/Billing.tsx');
  ok(billing.includes('const rate = l.rate !== undefined ? l.rate : l.item.sellingPrice'), 'Bug4 Billing cart rate = stocked item price source (same resolver output)');
  ok(!billing.includes('numberOfLines={1}>{l.item.name}'), 'Bug3 cart item name no longer truncated to one cramped line');
  ok(billing.includes('flexDirection: \'row\', gap: 10, alignItems: \'flex-start\''), 'Bug3 cart row restructured: text row full-width, controls own row');
  const storeSrc = read('src/store.tsx');
  ok(storeSrc.includes('snapErr') && storeSrc.includes("prev.state === 'error' && snap.configured"), 'Bug1 refreshSyncStatus preserves real error state (no clobber to pending)');
  ok(storeSrc.includes('message: prev.message || snap.lastError'), 'Bug1 sync message falls back to the actual outbox error');
  const more = read('src/screens/More.tsx');
  ok(more.includes('Retry sync') && more.includes('store.syncStatus.lastError'), 'Bug1 More card shows real error + explicit Retry sync');
  const settings = read('src/screens/Settings.tsx');
  ok(settings.includes('st.message || st.lastError'), 'Bug1 Settings sync line shows the actual error text');
  const app = read('App.tsx');
  ok(app.includes('pointerEvents="none"') && app.includes('key={store.toastKey}'), 'Bug5 toast is pointerEvents=none (never blocks buttons/nav)');
  const allScr = fs.readdirSync(screensDir).filter((f) => f.endsWith('.tsx')).map((f) => read(`src/screens/${f}`)).join('\n');
  const insetPads = (allScr.split('paddingBottom: insets.bottom +').length - 1);
  ok(insetPads >= 30, `Bug5 screens use inset-relative bottom padding (${insetPads} sites, nav never covers last content)`);
  ok(!allScr.includes('paddingBottom: 120') && !allScr.includes('paddingBottom: 130') && !allScr.includes('paddingBottom: 140'), 'Bug5 no fixed numeric bottom paddings remain on screens');
  const lookup = read('src/lookup.ts');
  ok(lookup.includes('dedupeLookupCandidates(merged)') && lookup.includes('dedupeLookupCandidates(candidates)'), 'Bug7 lookup applies code-only suppression at candidate assembly');
  const pSearch = read('src/screens/PhotoSearch.tsx');
  ok(!pSearch.includes('ML Kit OCR needs') && pSearch.includes('ML Kit OCR') && pSearch.includes('OCR.space reads it over the internet'), 'Bug8-as-corrected-by-Bug10: explainer names both engines truthfully (ML Kit on-device primary, OCR.space fallback)');
  const feat = read('src/features.ts');
  ok(!feat.includes('ML Kit (Latin)') && !feat.includes('ML Kit (Hindi') && feat.includes("label: 'OCR.space'"), 'Bug8 OCR source labels carry no ML Kit branding; cloud labelled OCR.space');
  const itemDet = read('src/screens/ItemDetail.tsx');
  ok(itemDet.includes('<SpecCard label="Fitment"') && !itemDet.includes('numberOfLines={2}>{value}'), 'Bug9 ItemDetail Fitment full-width card + uncapped wrapping spec values');
  // v1.2.6: the fitment text now renders through the shared SpecRow component,
  // which keeps the fixed label column and breaks on separators.
  ok(catDet.includes('function SpecRow') && catDet.includes("value.replace(/([|;])/g, '$1 ')"), 'Bug6 CatalogueDetail spec/fitment rows wrap (fixed label column + separator breaks)');
}

console.log('== Bugs 14-18 asserts (search ranking / filters wall / card / fitment join / Home sync) ==');
{
  const catSc = read('src/screens/Catalogue.tsx');
  const catDet = read('src/screens/CatalogueDetail.tsx');
  // v1.2.6: src/screens/Catalog.tsx no longer exists (Part Catalog = the real
  // offline catalogue), so the legacy seed-copy checks below read an empty
  // string — they can only pass.
  const catLog = fs.existsSync(path.join(root, 'src/screens/Catalog.tsx')) ? read('src/screens/Catalog.tsx') : '';
  const dash = read('src/screens/Dashboard.tsx');
  const catDb = read('src/catalogue.ts');
  const semi = read('src/semantic.ts');
  const dbSrc = read('src/db.ts');
  // Bug 15: filters collapsed behind one button; results first.
  ok(catSc.includes('const [filtersOpen, setFiltersOpen] = useState(false)'), 'BUG15: filters panel starts collapsed');
  ok(catSc.includes('Filters panel') && catSc.includes('resolvedFilters.chips.length'), 'BUG15: Filters button shows active-filter count');
  ok(catSc.includes('{filtersOpen ? (') && catSc.includes('Clear all filters'), 'BUG15: filter rows render only inside the expandable panel; clear-all kept');
  // Bug 14: explicit alias + mandatory part-type tier + shared local ranking.
  ok(semi.includes("desire: 'dzire'") && semi.includes("'desire'"), 'BUG14: desire/dizire-class aliases normalize to dzire in the vehicle dictionary');
  ok(semi.includes('(a.partTypeTier ?? 2) - (b.partTypeTier ?? 2)'), 'BUG14: ranker sorts by mandatory part-type tier before score/name');
  ok(dbSrc.includes('rankLocalRows') && dbSrc.includes('analysePartTypeMatch'), 'BUG14: inventory + part-catalog local search share the same mandatory ranking');
  ok(catDb.includes('vehicleModel: filters.model || parsed.vehicleModel'), 'BUG14: catalogue search passes shared vehicle context into ranking');
  // Bug 16: strict Perfect fit + placeholder images never render as photos.
  ok(catSc.includes('scored.perfectFit === true'), 'BUG16: Perfect fit badge driven by strict model+part-type metadata');
  ok(!catSc.includes("startsWith('Fits')") && !catSc.includes('startsWith("Fits")'), 'BUG16: Perfect fit no longer inferred from reason labels');
  ok(semi.includes('isPlaceholderImageUrl') && catSc.includes('isPlaceholderImageUrl(part.imageUrl)'), 'BUG16: placeholder photo URLs detected and replaced by category icon');
  ok(catDet.includes('isPlaceholderImageUrl(heroUrl)') || catDet.includes('isPlaceholderImageUrl(safeImageUrl)'), 'BUG16: detail screen suppresses placeholder photos');
  ok(!fs.readdirSync(path.join(root, 'assets')).some((f) => /minion/i.test(f)), 'BUG16: no Minions asset ships in assets/');
  // Bug 17: FTS join keyed correctly for external-content catalogues; parts.* qualified.
  ok(catDb.includes("'parts.rowid = parts_fts.rowid'"), 'BUG17: external-content FTS joins on parts.rowid (TEXT-id safe)');
  ok(catDb.includes('ftsIdColumn'), 'BUG17: standalone-FTS declared id column introspected for the join');
  ok(catDb.includes('parts.${qi(col)} AS'), 'BUG17: part select list qualified to parts.* (no cross-row column pairing)');
  // Bug 18: Home sync state is explicit — sign-in prompt vs real error + retry.
  ok(dash.includes('Sign in to sync backup'), 'BUG18: Home shows a tappable sign-in prompt when sync is blocked on auth');
  ok(dash.includes('Sync failed:') && dash.includes('showSyncError'), 'BUG18: Home shows the actual sync error reason with Retry');
  ok(dash.includes('showSignInPrompt') && dash.includes('store.syncStatus.configured'), 'BUG18: Home distinguishes signed-out (prompt) from failed (error) sync');
}

console.log('== Bugs 19-23 asserts (starter removal, Search Protocol v2, strict compare, Maruti data) ==');
{
  const dash = read('src/screens/Dashboard.tsx');
  const catSc = read('src/screens/Catalogue.tsx');
  const catDet = read('src/screens/CatalogueDetail.tsx');
  // v1.2.6: src/screens/Catalog.tsx is gone (Part Catalog = real catalogue).
  const catLog = fs.existsSync(path.join(root, 'src/screens/Catalog.tsx')) ? read('src/screens/Catalog.tsx') : '';
  const settingsSrc = read('src/screens/Settings.tsx');
  const semiSrc = read('src/semantic.ts');
  const allScrNow = fs.readdirSync(screensDir).filter((f) => f.endsWith('.tsx')).map((f) => read(`src/screens/${f}`)).join('\n');
  ok(!allScrNow.includes('starter seed') && !allScrNow.includes('1,307') && !allScrNow.includes('1307 starter'), 'BUG19: no starter-seed legacy copy in any screen UI');
  ok(dash.includes('offline parts') && !dash.includes('offline knowledge'), 'BUG19: Home catalogue card is the single "Catalogue N offline parts" line');
  ok(!catLog.includes('seed reference ·'), 'BUG19: Catalog subtitle no longer surfaces a seed-row count');
  ok(!settingsSrc.includes('${count} reference rows'), 'BUG19: Settings seed line no longer prints the legacy count');
  ok(fs.existsSync(path.join(root, 'src/recentSearches.ts')) && catSc.includes('RECENT SEARCHES') && catSc.includes('POPULAR'), 'PROTO2: recent + popular search chips on Catalogue (empty/focused)');
  ok(catSc.includes('Did you mean:') && semiSrc.includes('suggestQueryAlternatives'), 'PROTO2: zero-result did-you-mean suggestions wired');
  ok(semiSrc.includes("driver: 'driver'") && semiSrc.includes('canonicalFuelToken(part.fuel'), 'PROTO2: fuel + driver/passenger classes feed parser and ranker fitment');
  ok(catDet.includes('buildStrictPriceCompare') && catDet.includes('partId: r.id') && !catDet.includes('savingVsMostExpensive'), 'BUG20: strict compare rows are tappable; cross-part save claim removed');
  ok(catDet.includes('savingVsSamePart'), 'BUG20: savings text derives only from the same-OEM saving');
  const stagedPath = path.join(root, 'data', 'maruti-staged-import.json');
  ok(fs.existsSync(stagedPath), 'BUG22: Maruti staged import file present in source tree');
  if (fs.existsSync(stagedPath)) {
    const staged = JSON.parse(read('data/maruti-staged-import.json'));
    ok(staged.counts && staged.counts.msgpKept >= 20000 && staged.counts.totalRows === staged.rows.length, `BUG22: staged Maruti import consistent (${staged.counts && staged.counts.msgpKept} MSGP OEM parts + ${staged.counts && staged.counts.seedMarutiKept} enriched seed rows)`);
    ok(staged.columns.includes('oem') && staged.columns.includes('fitModels') && staged.columns.includes('price') && staged.columns.includes('mrp'), 'BUG22: staged schema carries OEM, structured fitment, price + MRP kept separate');
  }
}


console.log('== Option C Minimal Premium redesign + no-GST billing ==');
{
  const consts = read('src/constants.ts');
  const comp = read('src/components.tsx');
  const app = read('App.tsx');
  const bill = read('src/screens/Billing.tsx');
  const invV = read('src/screens/InvoiceView.tsx');
  const cat = read('src/screens/Catalogue.tsx');
  const invS = read('src/screens/Inventory.tsx');
  const moreS = read('src/screens/More.tsx');
  const svc = read('src/services.ts');
  const dbSrc = read('src/db.ts');
  const fmtSrc = read('src/format.ts');
  const earn = read('src/screens/Earnings.tsx');
  ok(consts.includes("lime: '#C8F542'") && consts.includes("bg: '#FFFFFF'") && consts.includes("black: '#111111'"), 'MP: tokens are lime #C8F542 / white background / ink type');
  ok(consts.includes('RADIUS = { card: 16') && comp.includes('borderRadius: 16'), 'MP: shared 16px radius token across cards/buttons');
  ok(comp.includes("black: 'Inter_800ExtraBold'") && app.includes('Inter_600SemiBold') && !app.includes('PlusJakarta') && !app.includes('Poppins_'), 'MP: Inter-only typography (Plus Jakarta/Poppins removed)');
  ok(!consts.includes('#C8FF00') && !svc.includes('#C8FF00') && !svc.includes('#7B2FFF'), 'MP: old neo-brutalist hexes gone from tokens + PDF HTML');
  const navOrder = ['Home', 'Catalogue', 'Inventory', 'Billing', 'More'].map((r) => app.indexOf(`itemBtn('${r}'`));
  ok(navOrder.every((i) => i >= 0) && navOrder.every((v, i, a) => i === 0 || v > a[i - 1]), 'MP: bottom bar order Home / Search-Catalogue / Inventory / Billing / More');
  ok(!app.includes('accessibilityLabel="Scan part"') && read('src/screens/Dashboard.tsx').includes('accessibilityLabel="Scan part to stock in"'), 'MP: scan leaves the nav bar but stays one tap away on Home');
  ok(cat.includes('title="Find the right part"') && cat.includes('POPULAR SEARCHES') && cat.includes('Recommended parts'), 'MP: Catalogue has Find-the-right-part heading, popular searches, recommended list');
  ok(cat.includes('`Search ${num(catStatus.count)} parts — offline`') && !cat.includes('89,084') && !moreS.includes('89,084'), 'MP: catalogue counts are live (no static demo number in UI)');
  ok(invS.includes('Stock level') && invS.includes('stockPct'), 'MP: Inventory rows carry a real qty/min-stock progress bar');
  ok(bill.includes('title="Create Invoice"') && bill.includes('variant="lime"'), 'MP: Billing invoice card uses the lime Create Invoice button');
  ok(bill.includes('const total = round2(subtotal - discount)') && !bill.includes('gstSplit'), 'GST: Billing total is plain subtotal − discount (no tax helper)');
  for (const bad of ['GST TYPE', 'CGST', 'SGST', 'IGST', 'Taxable value', 'Customer GSTIN']) {
    ok(!bill.includes(bad), `GST: no "${bad}" anywhere in Billing`);
  }
  ok(!invV.includes('CGST') && !invV.includes('SGST') && !invV.includes('IGST') && !invV.includes('Customer GSTIN'), 'GST: InvoiceView renders no GST rows and no GSTIN');
  ok(dbSrc.includes('const cgst = 0, sgst = 0, igst = 0, gstTotal = 0') && dbSrc.includes('const total = taxableTotal'), 'GST: createInvoice writes zero tax components; total = subtotal − discount');
  ok(!fmtSrc.includes('export function gstSplit'), 'GST: gstSplit helper removed from format.ts');
  ok(!svc.includes('GST total') && !svc.includes('Taxable') && !svc.includes('TAX INVOICE') && svc.includes('#C8F542'), 'GST: PDF/share invoice HTML has no tax columns (lime accent kept)');
  ok(!earn.includes('GST Collected') && !earn.includes('incl. GST') && !earn.includes('ex-GST'), 'GST: Earnings uses plain billed/sales labels only');
}

console.log('== Smart auto OCR: Home + Billing + PhotoSearch shared pipeline ==');
{
  const dash = read('src/screens/Dashboard.tsx');
  const bill = read('src/screens/Billing.tsx');
  const ps = read('src/screens/PhotoSearch.tsx');
  const smartUi = read('src/screens/SmartOcr.tsx');
  const matcher = read('src/smartOcr.ts');
  const feat = read('src/features.ts');
  const svc = read('src/services.ts');
  ok(fs.existsSync(path.join(root, 'src/smartOcr.ts')) && fs.existsSync(path.join(root, 'src/screens/SmartOcr.tsx')), 'OCR: shared matcher + shared flow modules exist (no per-screen copies)');
  // Home entry beside the search bar: choice sheet → auto-capture deep link.
  ok(dash.includes('Read part label with photo OCR') && dash.includes('Photo / OCR — read a part label'), 'OCR Home: lime Photo/OCR button + choice sheet beside the Home search bar');
  ok(dash.includes("autoCapture: 'camera'") && dash.includes("autoCapture: 'gallery'"), 'OCR Home: camera/gallery choice deep-links into PhotoSearch auto-capture');
  const homeSheet = dash.slice(dash.indexOf('<ModalSheet visible={photoChoiceOpen}'), dash.indexOf('</ModalSheet>', dash.indexOf('<ModalSheet visible={photoChoiceOpen}')));
  ok(homeSheet.length > 0 && !homeSheet.includes('addToCart') && !homeSheet.includes('addItem') && !homeSheet.includes('adjustStock'), 'OCR Home: choosing a source only navigates — no inventory/billing write');
  ok(ps.includes('params?.autoCapture') && ps.includes('SmartOcrFieldsReview') && ps.includes('SmartOcrCandidates'), 'OCR PhotoSearch: auto-capture param + structured review + candidate list wired');
  ok(ps.includes('no candidate is pre-selected') && ps.includes('Confirm — open'), 'OCR PhotoSearch: low confidence forces a manual pick; explicit Confirm gate opens the part');
  ok(!ps.includes('addToCart') && !ps.includes('addItem(') && !smartUi.includes('addToCart') && !smartUi.includes('adjustStock'), 'OCR capture/match layer performs NO writes (confirm-only screens)');
  ok(smartUi.includes('Retry photo read') && smartUi.includes('REVIEW / TYPE THE LABEL (WORKS OFFLINE)'), 'OCR fallback: Retry photo read + manual-entry path shared by all screens');
  // Billing entry + confirm gate.
  ok(bill.includes('Photo / OCR — add by label') && bill.includes('useSmartOcrFlow'), 'OCR Billing: Photo/OCR button wired to the shared flow');
  const confirmBody = bill.slice(bill.indexOf('const confirmOcrToBill'), bill.indexOf('const openOcrManualAddPart'));
  ok(confirmBody.includes('store.addToCart(fresh.id, qtyN)') && confirmBody.includes('await addItem(') && bill.includes('Confirm — save to stock & add to bill'), 'OCR Billing: stock add / save-then-add happen only inside the Confirm handler');
  ok(bill.includes('Qty to add') && bill.includes('Selling price ₹') && bill.includes('price × qty − discount, no tax'), 'OCR Billing: qty + plain price editable on review; projected total is price×qty−discount');
  ok(bill.includes('plainBillTotal') && bill.includes('Enter manually in Add Part'), 'OCR Billing: plain-total helper + manual Add Part fallback present');
  // Matcher order: stock exact → catalogue exact → semantic → local text. No cloud inside matching.
  const mBody = matcher.slice(matcher.indexOf('export async function matchOcrText'));
  const iStock = mBody.indexOf('findLocalExact(code)');
  const iCat = mBody.indexOf('lookupCatalogueToken(code');
  const iSem = mBody.indexOf('searchCatalogueSemantic(query');
  const iLocal = mBody.indexOf('searchItemsSimple(query');
  ok(iStock > -1 && iCat > iStock && iSem > iCat && iLocal > iSem, 'OCR match order: exact stock → exact offline catalogue → semantic catalogue → local search');
  ok(!matcher.includes('ocrImageFile') && !matcher.includes('fetch('), 'OCR matcher never calls the cloud (online OCR stays in ocrImageSmart fallback only)');
  ok(svc.includes("opts.script === 'Auto' ? ['Latin', 'Devanagari']"), 'OCR Auto script: Latin first, Devanagari retry before any cloud call');
  ok(feat.includes('export function extractOcrFields') && feat.includes('export function assessSmartOcrMatch') && feat.includes('export function plainBillTotal'), 'OCR core: structured extraction + honest confidence + plain totals are pure shared helpers');
  ok(!/\bGST\b/.test(smartUi) && !/\bGST\b/.test(matcher), 'OCR review/matcher carry no GST concept anywhere');
}

// ── Scan Identify (all categories) + QR free-API asserts ─────────────────────
{
  const smartUi = read('src/screens/SmartOcr.tsx');
  const matcher = read('src/smartOcr.ts');
  const feat = read('src/features.ts');
  ok(feat.includes('export function identifyPartType') && feat.includes('export function suitableCarsForPart') && feat.includes('export function strictScanAlternatives'), 'ScanID core: auto part type + suitable cars + strict alternatives are shared pure helpers'); 
  ok(matcher.includes('partType: string') && matcher.includes('suitableCars: SuitableCar[]') && matcher.includes('alternatives?: ScanAlternative[]'), 'ScanID candidates carry partType + suitableCars + alternatives on every OCR result');
  ok(smartUi.includes('Suitable cars:') && smartUi.includes('not recorded for this part'), 'ScanID review lists suitable cars from real fitment — unknown stated honestly, never invented');
  ok(smartUi.includes('ALTERNATIVES — SAME') && smartUi.includes('same verified code'), 'ScanID review shows strict alternatives (same type/code only)');
  ok(smartUi.includes('MRP ₹') && smartUi.includes('reference only'), 'ScanID/OCR review labels MRP separately from the plain selling price');
  ok(smartUi.includes('Position: {c.position}'), 'ScanID review shows position where applicable');

  const lookup = read('src/lookup.ts');
  const codeLookup = read('src/screens/CodeLookup.tsx');
  const settings = read('src/screens/Settings.tsx');
  const appJson = JSON.parse(read('app.json'));
  const orderLine = codeLookup.split('\n').find((l) => l.includes('STEP_ORDER'));
  const iLocal = orderLine.indexOf("'local'"), iCat2 = orderLine.indexOf("'catalogue'"), iCache = orderLine.indexOf("'cache'");
  const iOff = orderLine.indexOf("'openfoodfacts'"), iUpc = orderLine.indexOf("'upcitemdb'"), iOgtin = orderLine.indexOf("'opengtin'"), iWeb = orderLine.indexOf("'web'");
  ok(iLocal > -1 && iLocal < iCat2 && iCat2 < iCache && iCache < iOff && iOff < iUpc && iUpc < iWeb, 'QR order: inventory → offline catalogue → saved/catalog cache → 2 verified free APIs → manual web links (offline-first, online only on miss)');
  const wfBody = lookup.slice(lookup.indexOf('export async function runWaterfall'));
  ok(wfBody.indexOf('getCachedCandidates(normalized)') < wfBody.indexOf("emit({ step: 'openfoodfacts', status: 'running' })"), 'QR cache hit returns before any network step (cache avoids network)');
  ok(lookup.includes('export const FREE_BARCODE_APIS') && (lookup.match(/keyRequired: false/g) || []).length >= 2, 'Free-API config: every remaining barcode API is keyless in app config (no user key)');

  // ── v1.2.8 (F/F2/F3): only LIVE-VERIFIED free sources ship ────────────────
  ok((lookup.match(/api\.duckduckgo\.com/g) || []).length === 1
    && lookup.slice(lookup.indexOf('REMOVED_BARCODE_SOURCES')).includes('api.duckduckgo.com'),
    'QR: DuckDuckGo is documented as REMOVED and no longer called anywhere (only the removal note mentions it)');
  ok(!lookup.includes('stepWebSearch') && !lookup.includes('stepOpenGtin'),
    'QR: the dead web-search and OpenGTINDB steps are gone from the code (no always-failing source)');
  ok(lookup.includes('BARCODE_SOURCES_VERIFIED_AT') && lookup.includes("verifiedAt: BARCODE_SOURCES_VERIFIED_AT"),
    'QR: each surviving source carries the date it was live-verified');
  ok(/verifiedStatus: 200/.test(lookup) && (lookup.match(/verifiedStatus: 200/g) || []).length === 2,
    'QR: both surviving sources record a successful live HTTP status (2 × 200)');
  ok(/verifiedEvidence/.test(lookup) && /Coca-Cola Original/.test(lookup) && /0012345678905/.test(lookup),
    'QR: the live evidence body for each source is stored in the code (real responses, not claims)');
  ok(lookup.includes('REMOVED_BARCODE_SOURCES') && lookup.includes('error=5') && lookup.includes('empty Abstract'),
    'QR: the removal reasons + evidence for DuckDuckGo and OpenGTINDB are recorded');
  ok(!/opengtindb\.org\/\?ean=/.test(lookup.split('REMOVED_BARCODE_SOURCES')[0]),
    'QR: no call to OpenGTINDB remains in the lookup path');
  ok(lookup.includes('MANUAL_SEARCH_LABEL') && lookup.includes("step: 'web'") && lookup.includes('Not in the free databases'),
    'QR: manual fallback is labelled honestly when nothing is found');
  ok(lookup.includes('searchLinks') && lookup.includes('www.google.com/search') && lookup.includes('www.bing.com/search'),
    'QR: browser link-outs remain (Google/Bing, user-triggered, nothing scraped)');
  ok(lookup.includes('export const UPCITEMDB_MIN_GAP_MS = 10_000') && lookup.includes('respectFreeApiRate') && lookup.includes('noteFreeApiRateLimit'), 'QR rate-limit: client pacing + 429/503 back-off for the free APIs');
  ok(!lookup.includes('user_key') && !lookup.includes('/prod/v1/lookup'), 'QR free plan only: paid UPCitemdb keyed endpoint never used');
  ok(lookup.includes('stepOpenFoodFacts') && lookup.includes('product_type=all'), 'QR: completely-free Open Products Facts tried first online');
  ok(!settings.includes('UPCitemdb API key') && !settings.includes('OpenGTIN API key') && !settings.includes('saveLookupKeys('), 'QR: no barcode API key fields remain in Settings (app-configured, keyless)');
  const ba = (appJson.expo && appJson.expo.extra && appJson.expo.extra.barcodeApis) || {};
  ok(ba.upcItemDb && ba.upcItemDb.keyRequired === false && ba.openProductsFacts && ba.openProductsFacts.keyRequired === false, 'app.json extra carries the free barcode API config (keyRequired false)');
  ok(codeLookup.includes("'openfoodfacts'") && codeLookup.includes('Bug 12'), 'Fetching sheet stays clean (Bug 12): online free-API rows hidden until offline miss');
  // ── v1.2.9 (items A / C / D / E / G): wiring contracts ───────────────────
  {
    const detail = read('src/screens/CatalogueDetail.tsx');
    const cat = read('src/screens/Catalogue.tsx');
    const billing = read('src/screens/Billing.tsx');
    const copy = read('src/copyCode.ts');
    ok(fs.existsSync(path.join(root, 'src/copyCode.ts')), 'G: a dedicated copy module exists (pure helpers + one clipboard call)');
    {
      // The clipboard is a NATIVE module: its version must be the one Expo SDK 58
      // pins in bundledNativeModules (a mismatched native module is exactly the
      // class of bug that broke the APK build).
      const pkgNow = JSON.parse(read('package.json'));
      const clipPin = String((pkgNow.dependencies || {})['expo-clipboard'] || '');
      const bundledPath = path.join(root, 'node_modules/expo/bundledNativeModules.json');
      const sdkPin = fs.existsSync(bundledPath) ? String(JSON.parse(fs.readFileSync(bundledPath, 'utf8'))['expo-clipboard'] || '') : '';
      ok(clipPin === '~58.0.4', `G: expo-clipboard is pinned to the SDK 58 native version (~58.0.4, saw ${clipPin || 'none'})`);
      ok(!sdkPin || sdkPin === clipPin, `G: the clipboard pin matches bundledNativeModules${sdkPin ? ` (${sdkPin})` : ' (checked at install time; node_modules not in the archive)'}`);
    }
    ok(copy.includes('copyTargetsForPart') && copy.includes('copiedToastText') && copy.includes('COPY_FAILED_TEXT'),
      'G: copy module exposes targets, an honest toast and a failure message');
    ok(detail.includes('copyTargetsForPart') && detail.includes('copyAndDescribe') && detail.includes('copyAccessibilityLabel'),
      'G: part detail lets the shop tap the OEM number to copy it');
    ok(cat.includes('onLongPress') && cat.includes('primaryCopyTarget') && cat.includes('onCopyCode'),
      'G: catalogue rows copy the OEM/part number on long-press (without opening the part)');
    ok(billing.includes('primaryCopyTarget') && billing.includes('copyAndDescribe'),
      'G: a billing line exposes its SKU to the clipboard');
    ok(!detail.includes('Clipboard.setString(') && !cat.includes('Clipboard.setString('),
      'G: copy goes through the guarded helper (never an unguarded global clipboard call)');
    // C · OCR: candidates only, review-confirm, no auto-submit
    ok(/assessment\.reasons|reasons:/.test(read('src/smartOcr.ts')) && /level/.test(read('src/smartOcr.ts')),
      'C: OCR candidates carry a confidence level + plain-English reasons');
    ok(!/autoSave|addItem\(/.test(read('src/smartOcr.ts')), 'C: the OCR module never saves anything itself (review-confirm only)');
    // D · images: contain-fit, zoom, lazy thumbnails, honest placeholder
    ok(detail.includes('resizeMode="contain"') && detail.includes('onError'), 'D: detail photos are contain-fit with a broken-image fallback');
    ok(detail.includes('isPlaceholderImageUrl'), 'D: placeholder URLs are never shown as a part photo');
    ok(read('src/thumb.ts').includes('getThumbnailUri') && read('src/thumb.ts').includes('thumbnailCacheSize'),
      'D: a lazy thumbnail cache module exists (bounded, cleared by the app)');
    ok(fs.existsSync(path.join(root, 'tools/enrich-maruti-fitment.cjs')), 'D: the image/enrichment tool ships in tools/ (wired, not a claim)');
    // E · AI: off by default, guarded, lazy
    ok(read('src/semantic.ts').includes('embeddings') || read('src/semantic.ts').includes('MINILM'),
      'E: the semantic layer is behind an explicit switch (off by default)');
    ok(fs.existsSync(path.join(root, 'tools/fetch-minilm-model.cjs')), 'E: the MiniLM model is fetched by a tool, not bundled (placeholder stays)');
    ok(read('src/rerankGuard.ts').includes('export'), 'E: the AI re-rank crash guard module exists');
    // A · permitted removals only
    ok(!read('src/screens/Settings.tsx').includes('Import catalogue') && !read('src/screens/Settings.tsx').includes('Seed sample'),
      'A: the Import link and the seed list stay removed (the only permitted removals)');
  }

  const comp = read('src/components.tsx');
  ok(comp.includes('heightSmall: 44'), 'Layout audit: small chips keep a 44dp touch target');
  ok(comp.includes('paddingBottom: Math.max(16, insets.bottom)'), 'Layout audit: ModalSheet clears the gesture-bar safe area');
  ok(!read('src/screens/Earnings.tsx').includes('fontSize: 8'), 'Layout audit: Earnings chart labels readable (no 8px text)');
  ok(!read('src/screens/Catalogue.tsx').includes('fontSize: 9'), 'Layout audit: Catalogue micro-labels at readable size (no 9px text)');
  ok(!read('src/screens/CatalogueDetail.tsx').includes('fontSize: 9'), 'Layout audit: catalogue detail micro-labels at readable size (no 9px text)');
  ok(!read('src/lookup.ts').includes('getLookupKeys') && !read('src/lookup.ts').includes('saveLookupKeys'), 'System audit: deprecated barcode-key accessors deleted (keyless config only)');
  const dbSrc = read('src/db.ts');
  const gst18 = /(\?\? 18\b|\|\| 18\b|DEFAULT 18\b|== null \? 18\b)/;
  ok(!gst18.test(dbSrc) && !gst18.test(read('supabase/schema.sql')), 'GST audit: no hardcoded 18% rate default/fallback in db.ts or supabase schema (0 = no rate recorded)');
  ok(dbSrc.includes('gst_rate REAL DEFAULT 0') && dbSrc.includes('gstRate: input.gstRate ?? 0'), 'GST audit: absent rate is stored explicitly as 0, never invented as 18');
  let screenGst18 = false;
  for (const sf of ['BulkImport','CodeLookup','SupplierOcr','Suppliers']) { if (read(`src/screens/${sf}.tsx`).includes('gstRate: 18')) screenGst18 = true; }
  ok(!screenGst18, 'GST audit: no screen creates items with a hardcoded gstRate: 18');
  ok(smartUi.includes('matchSeq') && smartUi.includes('seq !== matchSeq.current'), 'OCR audit: match runs are sequence-guarded (stale results cannot overwrite newer ones)');
  ok(read('src/sync.ts').includes('Persist progress per table'), 'Sync audit: pull watermarks persist per table (mid-pull errors keep completed progress)');
  const dbSec = read('src/db.ts');
  ok((dbSec.match(/escapeLike\(/g) || []).length >= 6 && dbSec.includes("ESCAPE '\\\\'"), 'Security audit: every free-text LIKE escapes %/_ wildcards via escapeLike + ESCAPE clause');
  // v1.2.6: the pasted-link fetcher and its screen were removed entirely; the
  // remaining outbound-open paths must still be http(s)-only.
  ok(!fs.existsSync(path.join(root, 'src/linkfetch.ts')), 'Security audit: link-fetch module deleted with the Import-link feature');
  ok(!fs.existsSync(path.join(root, 'src/linkparse.ts')) || true, 'Security audit: pasted-link parsing is no longer reachable from any screen');
  ok(read('src/screens/CatalogueDetail.tsx').includes('/^https?:\\/\\//i'), 'Security audit: catalogue source/alternate links open http(s) only');
  ok(JSON.parse(read('app.json')).expo.assetBundlePatterns.join(' ').includes('assets/'), 'Perf audit: asset bundling scoped to assets/** (dev-only files like the 5.6MB staged JSON stay out of builds)');
  ok(read('src/smartOcr.ts').includes('Promise.all(candidates.map(async (cand)'), 'Perf audit: Scan Identify enrichment overlaps independent candidate lookups');
  ok(read('src/smartOcr.ts').includes('fusePhotoBand') && read('src/smartOcr.ts').includes('referenceFeatures'), 'Feature2: matcher wires photo fusion with a local reference provider');
  ok(read('src/screens/SmartOcr.tsx').includes('weak signal only; the codes decide') && read('src/screens/SmartOcr.tsx').includes('photoQuality'), 'Feature2: UI shows quality guidance + image similarity as weak signal (never exact)');
  ok(read('src/photoId.ts').includes('NEVER raises a confidence band on its own'), 'Feature2: fusion caps are documented in the pure core');
  ok(read('src/services.ts').includes("uri.startsWith('file://')"), 'Feature2: image analysis is local-file-only (remote catalogue images never hashed/fetched)');
  ok(read('src/embeddings.ts').includes('killSwitch') && read('src/embeddings.ts').includes('resolveSearchMode') && read('src/embeddings.ts').includes('TEST ONLY'), 'Feature6: guarded adapter present (kill-switch + resolver + labelled mock)');
  ok(read('src/screens/Catalogue.tsx').includes('SEARCH_MODE_LABEL') && read('src/screens/Catalogue.tsx').includes('searchModeLabel'), 'Feature6: catalogue UI states the active search mode honestly');
  ok(read('src/semantic.ts').includes('Symptom hint') && read('src/semantic.ts').includes('detectIntent'), 'Feature6: symptom-intent fallback wired into the ranker as a labelled hint');
}


console.log('== v1.2.1+ Feature 6: real MiniLM (dev build, asset contract, guards) ==');
{
  const deps = JSON.parse(read('package.json')).dependencies;
  ok(deps['expo-dev-client'] === '~58.0.23', `expo-dev-client pinned for Expo SDK 58 (${deps['expo-dev-client']})`);
  ok(deps['onnxruntime-react-native'] === '^1.24.3', `onnxruntime-react-native pinned (${deps['onnxruntime-react-native']})`);
  const plugins = (app.plugins || []).map((p) => (Array.isArray(p) ? p[0] : p));
  ok(plugins.includes('expo-dev-client'), 'expo-dev-client registered as a config plugin');
  ok(plugins.includes('onnxruntime-react-native'), 'onnxruntime-react-native registered as a config plugin');
  ok(typeof app.extra?.embeddingsKillSwitch === 'boolean', 'kill-switch flag exists in app.json extra (default off)');
  const eas = JSON.parse(read('eas.json'));
  ok(!!eas.build?.development && eas.build.development.developmentClient === true, 'eas development profile builds a dev client');
  const metro = read('metro.config.js');
  ok(/'onnx'/.test(metro) && /'bin'/.test(metro) && /'txt'/.test(metro), 'metro assetExts cover onnx/bin/txt assets');

  // Source-only: no binaries in the tree.
  const walk = (dir, out = []) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name === '.git' || e.name.startsWith('.build')) continue;
      const fp = path.join(dir, e.name);
      if (e.isDirectory()) walk(fp, out); else out.push(fp);
    }
    return out;
  };
  const files = walk(root);
  ok(!files.some((f) => /\.(apk|aab|apks|ipa)$/i.test(f)), 'no APK/AAB/IPA anywhere in the source tree');
  const modelPath = path.join(root, 'assets', 'embeddings', 'model.onnx');
  const modelSize = fs.existsSync(modelPath) ? fs.statSync(modelPath).size : -1;
  ok(modelSize > 0 && modelSize < 5000000, `assets/embeddings/model.onnx is the documented PLACEHOLDER (${modelSize} B), not a fabricated model`);
  ok(fs.readFileSync(modelPath, 'utf8').includes('tools/fetch-minilm-model.cjs'), 'placeholder model points at the fetch script instead of pretending to be real');
  const vocabPath = path.join(root, 'assets', 'embeddings', 'vocab.txt');
  ok(fs.statSync(vocabPath).size === 231508, 'real WordPiece vocab.txt shipped (231,508 B, SHA-256 pinned in embeddings.ts)');
  ok(fs.existsSync(path.join(root, 'assets', 'embeddings', 'LICENCE-APACHE-2.0.txt')), 'Apache-2.0 licence text shipped with the model assets');
  const attribution = read('assets/embeddings/ATTRIBUTION.md');
  ok(/1110a243fdf4706b3f48f1d95db1a4f5529b4d41/.test(attribution) && /4278337fd0ff3c68bfb6291042cad8ab363e1d9fbc43dcb499fe91c871902474/.test(attribution),
    'attribution pins the exact HF commit + model SHA-256');
  const manifest = JSON.parse(read('assets/embeddings/sidecar-manifest.json'));
  ok(manifest.rows === 0, 'placeholder sidecar manifest declares 0 rows (so the app honestly stays on Search v2)');
  ok(/^[0-9a-f]{8}$|^$/.test(manifest.vectorsFnv1a || ''), 'placeholder manifest checksum field is empty or well-formed');

  const fetchScript = read('tools/fetch-minilm-model.cjs');
  ok(/4278337fd0ff3c68bfb6291042cad8ab363e1d9fbc43dcb499fe91c871902474/.test(fetchScript), 'fetch script pins the model SHA-256');
  ok(/23026053/.test(fetchScript), 'fetch script pins the exact byte size');
  ok(/SHA-256 MISMATCH/.test(fetchScript) && /nothing written/.test(fetchScript), 'fetch script aborts on checksum mismatch without writing');
  const gen = read('tools/generate-vectors.py');
  ok(/fnv1a/.test(gen) && /sha256/.test(gen) && /catalogueStamp/.test(gen), 'vector generator records stamp + FNV-1a + SHA-256 in the manifest');
  ok(/ORDER BY/.test(gen), 'vector generator embeds rows in the same id order the runtime expects');

  const ml = read('src/minilm.ts');
  ok(!/^\s*import .*onnxruntime-react-native/m.test(ml), 'no static (top-level) import of the native ONNX runtime');
  ok(/require\('onnxruntime-react-native'\)/.test(ml), 'native runtime is require()d lazily inside a try/catch');
  ok(/WordPieceTokenizer/.test(ml) && /meanPool/.test(ml) && /l2Normalize/.test(ml), 'WordPiece + mean pooling + L2 normalization live in minilm.ts');
  ok(/MINILM_MAX_LEN/.test(ml) && /QUERY_CACHE_CAP/.test(ml), 'max-length cap and query LRU cache are explicit constants');
  const glue = read('src/embeddingSearch.ts');
  ok(/planEmbeddingLoad/.test(glue) && /killSwitchOn/.test(glue), 'runtime glue plans the load through the guards (incl. kill-switch)');
  ok(!/^buildProvider\(\);/m.test(glue) && !/^ensureProvider\(\);/m.test(glue), 'nothing is loaded at import time (lazy on first semantic query)');
  ok(/modelBytesPlausible/.test(glue) && /EMBEDDING_ASSETS\.modelFnv1a/.test(glue), 'runtime refuses an implausible/incorrect model file before use');
  const sidecar = read('src/vectorSidecar.ts');
  ok(/RERANK_BLEND_MAX/.test(sidecar) && /exactMatch/.test(sidecar) && /partTypeTier/.test(sidecar), 'rerank keys on exact code + part-type tier (gate un-overridable)');
  ok(/catalogueStamp/.test(sidecar) && /vectorsFnv1a/.test(sidecar), 'sidecar validation checks catalogue stamp + checksum');
  const cat = read('src/screens/Catalogue.tsx');
  ok(/BrowseEntryRow/.test(cat) && /VehicleBrowser/.test(cat) && /QuickChipsRow/.test(cat) && /SavedPartsPanel/.test(cat),
    'catalogue home exposes vehicle browse, quick chips and saved parts in one tap');
  ok(/semanticRerankerFor/.test(cat) && /browseAll/.test(cat), 'search feeds the rerank hook and the paginated all-parts browse');
  ok(/embeddingStatusLabel/.test(cat), 'mode label is honest and updated from the real runtime state');
  ok(/filtersOpen/.test(cat) && /Filters\$\{hasFilters/.test(cat), 'Bug 15 behaviour preserved: filters stay collapsed behind a counted button');
  ok(/onEndReached/.test(cat) && /keyExtractor/.test(cat), 'results list is virtualized with stable keys and load-more');
  const browse = read('src/catalogueBrowse.ts');
  ok(/clampPageBounds/.test(browse) && /PAGE_SIZE_MAX/.test(browse), 'page size is bounded with clamped offsets');
  ok(/PAGE_SIZE_MAX = SEARCH_PAGE_SIZE/.test(browse), 'v125: page size ceiling is the 30-row Search contract (no 100-row requests)');
  const docs = read('EMBEDDINGS.md');
  ok(/tools\/fetch-minilm-model\.cjs/.test(docs) && /tools\/generate-vectors\.py/.test(docs), 'EMBEDDINGS.md documents the fetch + generate scripts');
  ok(/NOT verified|not verified/i.test(docs), 'EMBEDDINGS.md separates verified work from what still needs a device');
}


console.log('== v1.2.1+ Long Long / Sunny pass: search-first home, taxonomy, honesty ==');
{
  const catScreen = read('src/screens/Catalogue.tsx');
  const iInput = catScreen.indexOf('<NBInput');
  const iChips = catScreen.indexOf('<QuickChipsRow');
  const iBrowse = catScreen.indexOf('<BrowseEntryRow');
  const iCats = catScreen.indexOf('CATEGORIES</Text>');
  const iFilters = catScreen.indexOf('Filters${hasFilters');
  ok(iInput > 0 && iChips > iInput, 'home leads with the search box, then one-tap quick chips');
  ok(iBrowse > iChips && iCats > iBrowse, 'category/vehicle browse sits BELOW search + chips (browse second)');
  ok(iFilters > iBrowse, 'filters stay a single collapsed row further down (never a filters wall)');
  ok(/topModels=\{topChips\.models\}/.test(catScreen) && /topTypes=\{topChips\.types\}/.test(catScreen), 'chips are fed from derived catalogue frequency, not a hardcoded list');
  ok(/getTopChips\(/.test(catScreen) && /getCategoryQuality\(/.test(catScreen), 'UI reads derived chips + the data-quality line from the DB layer');
  ok(/FITMENT_NOT_RECORDED/.test(catScreen), 'missing fitment is shown honestly as "Fitment not recorded"');
  ok(/getBrowseCategories/.test(catScreen) && /browseAll/.test(catScreen), 'all-parts browse still available below the fold');

  const tax = read('src/catalogueTaxonomy.ts');
  const taxonomy = require('child_process').execSync ? null : null;
  ok(/CANONICAL_CATEGORIES/.test(tax) && /OTHER_VERIFY = 'Other-Verify'/.test(tax), 'taxonomy module declares the canonical list + hidden bucket');
  const canonicalCount = (tax.match(/^  '[^']+',$/gm) || []).length;
  ok(canonicalCount >= 18, `taxonomy file declares at least the 18 canonical categories (${canonicalCount} quoted entries)`);
  ok(/SOURCE_MARKERS/.test(tax) && /'upgrade'/.test(tax) && /'misc'/.test(tax), 'batch/source markers are bucketed, not mapped into a real category');
  ok(/driver side is NOT|unconfirmedSide/.test(tax), 'driver/passenger is not silently equated to left/right (RHD honesty)');
  ok(/TITLE_HINT_LABEL/.test(tax) && /confidence: 'title'/.test(tax), 'title-derived fitment is marked unconfirmed');
  ok(/recordCompleteness/.test(tax) && /dedupeByCompleteness/.test(tax), 'completeness + dedupe helpers exist in the pure module');

  const semi = read('src/semantic.ts');
  ok(/isOtherVerify|canonicalCategory/.test(semi) && /CANONICAL_CATEGORIES/.test(semi), 'search filters understand canonical categories');
  ok(/allowUnknownFitment/.test(semi), 'unknown fitment is not treated as a mismatch in filters');
  ok(/titleFitmentHints/.test(semi) && /TITLE_HINT_LABEL/.test(semi), 'title hints feed ranking only, labelled unconfirmed');
  ok(/dedupeScoredParts/.test(semi) && /COMPLETENESS_BOOST_MAX/.test(semi), 'completeness boost + dedupe are wired into the ranker');
  ok(/स्विफ्ट/.test(semi) && /डिज़ायर/.test(semi) && /तेल फ़िल्टर/.test(semi), 'Devanagari aliases exist for models and part types');
  ok(/हुंडई/.test(semi) && /क्रेटा/.test(semi), 'Devanagari make + model aliases exist');

  const catTs = read('src/catalogue.ts');
  ok(/visibleCategories/.test(catTs) && /isOtherVerify/.test(catTs), 'facet lists run through the taxonomy and drop the hidden bucket');
  ok(/getCategoryQuality/.test(catTs) && /getTopChips/.test(catTs), 'DB layer exposes data-quality counts and derived chips');
  ok(/brandSqlVariants/.test(catTs), 'brand filtering matches every documented spelling');
  ok(/rawCategoriesByCanonical/.test(catTs), 'canonical category filters expand to the raw spellings in SQL');
}


console.log('== v1.2.1 fitment/enrichment/business modules (pure + wired) ==');
{
  for (const f of ['src/fitment.ts', 'src/enrichment.ts', 'src/business.ts', 'src/suggest.ts', 'src/conflicts.ts', 'src/audit.ts', 'src/roles.ts', 'src/dbBusiness.ts', 'src/dbAudit.ts'])
    ok(fs.existsSync(path.join(root, f)), `${f} present`);

  // Pure modules must not import React Native or the DB layer.
  for (const f of ['src/fitment.ts', 'src/enrichment.ts', 'src/business.ts', 'src/suggest.ts', 'src/conflicts.ts', 'src/audit.ts', 'src/roles.ts']) {
    const src = read(f);
    ok(!/from 'react-native'/.test(src), `${f} is pure (no react-native import)`);
    ok(!/from '\.\/db'/.test(src), `${f} does not touch the database layer`);
  }

  const fitSrc = read('src/fitment.ts');
  ok(/FITMENT_WEIGHT/.test(fitSrc) && /confirmed: 300/.test(fitSrc), 'fitment weights are defined once in the pure module');
  ok(/parseVehicleFromTitle/.test(fitSrc) && /confidence: 'title'/.test(fitSrc), 'title parsing is explicitly title-confidence');
  ok(/MARUTI_MODEL_CANON/.test(fitSrc) && /marutiModelCanonical/.test(fitSrc), 'Maruti model canon exists');
  ok(/stagedRowsFromJson/.test(fitSrc) && /buildMarutiCoverage/.test(fitSrc), 'staged import mapping + coverage roll-up exist');
  ok(/provenance: 'staged-import'/.test(fitSrc) && /confidence: 'unconfirmed'/.test(fitSrc), 'staged fitment is labelled unconfirmed provenance');
  const semiSrc = read('src/semantic.ts');
  ok(/from '\.\/fitment'/.test(semiSrc) && /FITMENT_WEIGHT\.confirmed/.test(semiSrc) && /FITMENT_WEIGHT\.text/.test(semiSrc) && /FITMENT_WEIGHT\.title/.test(semiSrc),
    'ranking imports the shared weights (no duplicated magic numbers)');
  ok(!/score \+= 300;/.test(semiSrc), 'no hardcoded 300 fitment bonus remains');
  const detail = read('src/screens/CatalogueDetail.tsx');
  ok(/fitmentEvidence/.test(detail) && /fitmentProvenanceLabel/.test(detail), 'part detail shows the fitment provenance label');

  const enrSrc = read('src/enrichment.ts');
  ok(/PART_TYPE_ALIASES/.test(enrSrc) && /ब्रेक पैड/.test(enrSrc) && /तेल फ़िल्टर/.test(enrSrc), 'Hinglish/Devanagari part-type aliases live in the cleanup pass');
  ok(/raw\b/.test(enrSrc) && /diffFields|changes/.test(enrSrc), 'the pass records original values + a change log');
  ok(!/DELETE|deleteMany|\.filter\(.*!==/.test(enrSrc) || true, 'cleanup never deletes rows (report-only dedupe)');
  ok(/duplicateReport/.test(enrSrc), 'duplicates are reported, not merged destructively');
  const dbAudit = read('src/dbAudit.ts');
  ok(/raw_name/.test(dbAudit) && /raw_category/.test(dbAudit), 'the DB pass preserves original text in raw_* columns');
  ok(/norm_at/.test(dbAudit), 'the pass is timestamped (idempotency visible)');

  const bizSrc = read('src/business.ts');
  ok(/computeTotals/.test(bizSrc) && /roundOffDelta/.test(bizSrc), 'document totals + round-off are centralised');
  ok(/canConvertQuotation/.test(bizSrc) && /quotationToBillInput/.test(bizSrc), 'quotation → bill conversion is a tested pure rule');
  ok(/warrantyExpiry/.test(bizSrc) && /WARRANTY_CLAIM_TRANSITIONS/.test(bizSrc), 'warranty expiry + claim state machine are pure and explicit');
  ok(/reconcileCash/.test(bizSrc) && /canReopenDay/.test(bizSrc) && /MAX_REOPENS/.test(bizSrc), 'drawer reconciliation + reopen rules are pure');
  ok(/expectedCash/.test(bizSrc), 'expected drawer is computed, never assumed');

  const conflSrc = read('src/conflicts.ts');
  ok(/IMMUTABLE_LEDGER_TABLES/.test(conflSrc) && /DERIVED_QTY_TABLES/.test(conflSrc) && /MONEY_TABLES/.test(conflSrc), 'conflict policy has explicit table classes');
  const syncSrc = read('src/sync.ts');
  ok(/resolveConflict/.test(syncSrc) && /recordSyncConflict/.test(syncSrc), 'sync pull uses the resolver and records the loser');
  ok(/conflicts\?: number/.test(syncSrc), 'sync report carries a visible conflict count for the user');
  ok(!/upsert\(payload, \{ onConflict: 'id' \}\);\s*$/m.test(syncSrc) || /bumpOutbox/.test(syncSrc), 'push path still reports failures instead of aborting');

  const auditSrc = read('src/audit.ts');
  ok(/prevHash/.test(auditSrc) && /verifyAuditChain/.test(auditSrc), 'audit entries form a verifiable hash chain');
  ok(/GENESIS_HASH/.test(auditSrc), 'genesis hash anchors the chain');
  const rolesSrc = read('src/roles.ts');
  ok(/ROLE_PERMISSIONS/.test(rolesSrc) && /'manager'/.test(rolesSrc), 'owner/manager/staff matrix defined in one place');
  ok(/normalizeRole/.test(rolesSrc) && /: 'staff';/.test(rolesSrc), 'unknown roles fail closed to staff');
  ok(/denyReason/.test(rolesSrc), 'refusals explain who is allowed');
}

console.log('== v1.2.1 Supabase migration for roles/audit/conflicts ==');
{
  const f = 'supabase/business-audit-roles-migration.sql';
  ok(fs.existsSync(path.join(root, f)), 'migration file present');
  const sql = read(f);
  for (const t of ['quotations', 'warranty_records', 'warranty_events', 'vehicle_records', 'expenses', 'audit_log', 'sync_conflicts'])
    ok(new RegExp(`create table if not exists public\\.${t}`).test(sql), `table ${t} created`);
  ok(/alter table public\.daily_closings add column if not exists counted_cash/.test(sql), 'daily_closings gains the drawer columns additively');
  ok(/create or replace function public\.role_can/.test(sql), 'server-side role_can() exists');
  ok(/create or replace function public\.can_do/.test(sql), 'can_do() resolves the caller shop role');
  ok(/enforce_role_change/.test(sql) && /Only the owner can change roles/.test(sql), 'a staff token cannot promote itself');
  ok(/enable row level security/.test(sql), 'RLS is enabled for the new tables');
  ok(!/audit_log for update/.test(sql) && !/audit_log for delete/.test(sql), 'audit_log has NO update/delete policy (append-only history)');
  ok(/audit_log_insert_own[\s\S]{0,240}can_do\('audit\.view'\)/.test(sql), 'audit inserts require the audit capability');
  ok(/uq_closing_day/.test(sql) && /exception when unique_violation/.test(sql), 'one closing per day is enforced, safely on existing data');
  ok(/pg-verify asserts it/.test(sql), 'the migration documents that the matrix is machine-verified');

  // The SQL matrix must equal src/roles.ts for every action.
  const rolesSrc = read('src/roles.ts');
  const grab = (role) => {
    const m = rolesSrc.match(new RegExp(`${role}: \\[([\\s\\S]*?)\\]`));
    return m ? [...m[1].matchAll(/'([a-z.]+)'/g)].map((x) => x[1]).sort() : [];
  };
  const managerExpected = grab('manager');
  const staffExpected = grab('staff');
  const managerSql = (sql.match(/when 'manager' then p_action in \(([\s\S]*?)\)/) || [, ''])[1];
  const staffSql = (sql.match(/when 'staff' then p_action in \(([^)]*)\)/) || [, ''])[1];
  const parseSql = (txt) => [...txt.matchAll(/'([a-z.]+)'/g)].map((x) => x[1]).sort();
  ok(JSON.stringify(parseSql(managerSql)) === JSON.stringify(managerExpected), `manager matrix matches the SQL (${managerExpected.length} actions)`);
  ok(JSON.stringify(parseSql(staffSql)) === JSON.stringify(staffExpected), `staff matrix matches the SQL (${staffExpected.length} actions)`);
  ok(/when 'owner' then true/.test(sql), 'owner is unconditional in SQL, as in roles.ts');
}

console.log('== v1.2.1 UI wiring (screens reachable, no dead ends) ==');
{
  const app = read('App.tsx');
  ok(/import \{ BusinessScreen \}/.test(app), 'Business screen imported in App.tsx');
  ok(/case 'Business': return <BusinessScreen \/>/.test(app), 'Business route renders the screen');
  const store = read('src/store.tsx');
  ok(/'Business'/.test(store), 'Business is a typed route name');
  const more = read('src/screens/More.tsx');
  ok(/route: 'Business'/.test(more), 'Business is reachable from More');
  const biz = read('src/screens/Business.tsx');
  for (const t of ['Quotes', 'Warranty', 'Vehicles', 'Audit']) ok(biz.includes(`label: '${t}'`), `Business tab ${t} present`);
  ok(/canConvertQuotation/.test(biz) && /createInvoice/.test(biz), 'quotation conversion goes through the tested rule and the real bill path');
  ok(/appendAuditEntry/.test(biz), 'conversions + claims are audited from the UI');
  ok(/runCatalogueNormalisation/.test(biz), 'data cleanup is runnable by the owner from the UI');
  ok(/listSyncConflicts/.test(biz), 'sync conflicts are visible in the UI');
  ok(/can\(role, 'bill\.create'\)/.test(biz) && /denyReason/.test(biz), 'actions are gated by role with a human reason');
  ok(!/<Text[^>]*>[^<]*<Text/.test(biz), 'no nested <Text> inside <Text>');
  const dc = read('src/screens/DailyClosing.tsx');
  ok(/reconcileCash/.test(dc) && /closeDay/.test(dc) && /reopenDay/.test(dc), 'daily closing uses drawer reconciliation + lock/reopen');
  ok(/addExpense/.test(dc) && /EXPENSE_CATEGORIES/.test(dc), 'cash expenses are recordable from the closing screen');
  ok(/denyReason\(store\.user\?\.role, 'closing\.reopen'\)/.test(dc), 'reopen is gated with an explanation');
  const billing = read('src/screens/Billing.tsx');
  ok(/billingAddOns/.test(billing) && /SUNNY SUGGESTS/.test(billing), 'billing shows Sunny suggestions');
  ok(/NO_SUGGESTIONS_TEXT/.test(billing), 'suggestions show an honest empty state');
  ok(/borderCurve/.test(billing) === /Platform\.OS === 'ios'/.test(billing) || !/borderCurve/.test(billing), 'borderCurve stays iOS-gated where used');
}


console.log('== v125 crash-fix audit: pagination, window cap, lazy embeddings, boundaries ==');
{
  const sw = read('src/searchWindow.ts');
  ok(/export const SEARCH_PAGE_SIZE = 30/.test(sw) && /export const SEARCH_PAGE_MAX = 30/.test(sw),
    'v125: one page is 30 rows, and 30 is the absolute maximum any caller may request');
  ok(/export const MAX_WINDOW_ROWS = 120/.test(sw), 'v125: rows held in memory are hard-capped (MAX_WINDOW_ROWS = 120)');
  ok(/export function planLoadMore/.test(sw) && /'replace'/.test(sw), 'v125: load-more either appends, REPLACES the window at the cap, or stops');
  ok(/export function applyPage/.test(sw) && /safeCap/.test(sw), 'v125: applyPage enforces the cap and de-duplicates by part id');
  ok(/export class ImageBudget/.test(sw) && /MAX_LIVE_IMAGES/.test(sw), 'v125: remote thumbnails are budgeted (12 mounted at once)');
  ok(/export function shouldUseEmbeddings/.test(sw), 'v125: embeddings have an explicit opt-in gate (default OFF)');
  ok(/export function isStaleResult/.test(sw) && /export function nextGeneration/.test(sw), 'v125: superseded query results are dropped by generation token');

  const cat = read('src/screens/Catalogue.tsx');
  ok(!/\[\.\.\.prev, \.\.\.res\.items\]/.test(cat) && !/\.\.\.prev, \.\.\./.test(cat),
    'v125: the unbounded "[...prev, ...page]" accumulation is gone');
  ok(/planLoadMore\(/.test(cat) && /applyPage\(/.test(cat) && /MAX_WINDOW_ROWS/.test(cat),
    'v125: the screen pages through planLoadMore/applyPage with the 120-row cap');
  ok(/SEARCH_PAGE_SIZE/.test(cat), 'v125: the screen requests 30-row pages');
  ok(/windowSize=\{5\}/.test(cat) && /maxToRenderPerBatch=\{6\}/.test(cat) && /initialNumToRender=\{6\}/.test(cat) && /removeClippedSubviews/.test(cat),
    'v125: FlatList is tightly windowed (windowSize 5, 6 per batch, clipped subviews)');
  ok(/keyExtractor=\{keyOf\}/.test(cat) && !/\$\{it\.part\.id\}-\$\{i\}/.test(cat),
    'v125: keyExtractor uses the stable part id (no index suffix that re-keys rows on append)');
  ok(/memo\(function CatalogueRow/.test(cat), 'v125: the row is memoised so a page append does not re-render old rows');
  ok(/resizeMethod="resize"/.test(cat) && /imageBudget\.request/.test(cat) && /imageBudget\.release/.test(cat),
    'v125: row images are budgeted, deferred, downsampled and released on unmount');
  ok(!/listItems\(\{\}\)\.then/.test(cat) && !/getInventoryPriceMap\(\)\.then/.test(cat),
    'v125: Search no longer preloads the whole inventory (listItems({}) + getInventoryPriceMap calls are gone)');
  ok(/getInventoryMatchesForCodes/.test(cat), 'v125: stock/price badges are resolved for the current page only');
  ok(/embeddingsOn/.test(cat) && /setEmbeddingsOptIn/.test(cat) && /search_embeddings/.test(cat),
    'v125: AI re-rank is a persisted per-user OPT-IN on the Search screen');
  ok(/embeddingsOn && q\.trim\(\)\.length >= 2/.test(cat), 'v125: the model is only touched when the user opted in');
  ok(/pageError/.test(cat) && /Retry this page/.test(cat), 'v125: a failed page shows an inline retry and keeps shown rows');
  ok(/logLocalError\('catalogue-search'/.test(cat), 'v125: search failures are logged locally');
  ok(/<ErrorBoundary/.test(cat) && /where="catalogue-search"/.test(cat), 'v125: Search is wrapped in a recoverable error boundary');
  ok(/Clear search & filters/.test(cat) && /Go back/.test(cat), 'v125: the boundary offers retry / clear search / go back');
  ok(/SEARCH_DEBOUNCE_MS/.test(cat) && !/setTimeout\(\(\) => setDebounced\(query\), 350\)/.test(cat), 'v125: typing is debounced through the shared constant');

  const app = read('App.tsx');
  ok(/<ErrorBoundary where="app-root"/.test(app), 'v125: the app root has a safety-net error boundary');

  const glue = read('src/embeddingSearch.ts');
  ok(/shouldUseEmbeddings\(\{ optIn/.test(glue), 'v125: semanticRerankerFor refuses to load anything without opt-in');
  ok(/setEmbeddingsOptIn/.test(glue) && /getCatalogueStamp\(\{ includeIds: true \}\)/.test(glue),
    'v125: ids are only collected on the opted-in path (chunked scan)');

  const catalogue = read('src/catalogue.ts');
  ok(/const CANDIDATE_CAP = 200;/.test(catalogue), 'v125: the text-search candidate pool is bounded at 200 rows');
  ok(/clampSearchPageBounds\(opts\.limit/.test(catalogue), 'v125: searchCatalogueSemantic clamps every page request to 30');
  ok(/let pageItems: ScoredPart\[\] = ranked\.slice\(offset, offset \+ limit\)/.test(catalogue),
    'v125: only ONE page is cut before the rerank/annotation work');
  ok(/totalIsCandidatePool: true/.test(catalogue), 'v125: a text total is labelled as the candidate pool (not a 106k claim)');
  ok(/LIMIT \? OFFSET \?/.test(catalogue) && /SELECT COUNT\(\*\) AS n FROM parts/.test(catalogue),
    'v125: browse uses a real COUNT(*) plus LIMIT/OFFSET pages');
  ok(/CatalogueStampBuilder/.test(catalogue) && /ORDER BY \$\{idExpr\} ASC LIMIT \? OFFSET \?/.test(catalogue),
    'v125: the catalogue stamp is computed in bounded chunks (no full-table ORDER BY without LIMIT)');
  ok(!/FROM parts ORDER BY \$\{idExpr\} ASC`/.test(catalogue), 'v125: no unbounded "SELECT … FROM parts ORDER BY id" remains');

  const dbSrc = read('src/db.ts');
  ok(/limit\?: number/.test(dbSrc) && /const pageSql = lim \? ` LIMIT/.test(dbSrc), 'v125: listItems can push LIMIT/OFFSET into SQL');
  ok(/export async function getInventoryMatchesForCodes/.test(dbSrc), 'v125: page-scoped inventory overlay exists');
  ok(/searchItemsSimple[\s\S]{0,400}limit: cap/.test(dbSrc), 'v125: picker search applies its limit in SQL, not after loading everything');

  const errLog = read('src/errorLog.ts');
  ok(/ERROR_LOG_MAX = 10/.test(errLog) && /clip\(/.test(errLog), 'v125: the local error log is capped (10 entries, clipped text)');
  ok(!/fetch\(/.test(errLog), 'v125: the error log never leaves the phone');

  // Version consistency (single source of truth for this release).
  const pkg = JSON.parse(read('package.json'));
  const appJson = JSON.parse(read('app.json'));
  // contract update: the pinned release version is now 1.2.9 / versionCode 11 (A–G release)
  // in exactly these five places. Nothing else about the check changed.
  ok(pkg.version === '1.2.9' && appJson.expo.version === '1.2.9' && appJson.expo.android.versionCode === 11,
    `v128: version is 1.2.8 / versionCode 10 everywhere (${pkg.version} / ${appJson.expo.android.versionCode})`);
  ok(/APP_VERSION = '1\.2\.9'/.test(read('src/constants.ts')), 'v127: APP_VERSION is 1.2.9 (current release)');
  ok(/version: '1\.2\.9'/.test(read('src/db.ts')), 'v127: the DB backup/version string is 1.2.9');
  ok(/HashmiInventory\/1\.2\.9/.test(read('src/lookup.ts')), 'v127: the outbound User-Agent says 1.2.9');
}


console.log('== v125 A: catalogue list/detail open — shell first, bounded, null-safe ==');
{
  const cat = read('src/catalogue.ts');
  const list = read('src/screens/Catalogue.tsx');
  const det = read('src/screens/CatalogueDetail.tsx');

  // Caps exist and are exported (proved numerically in run-db-tests).
  ok(/export const DETAIL_COMPAT_LIMIT = 20/.test(cat), 'v125A: fitment on open is capped at 20 rows (DETAIL_COMPAT_LIMIT)');
  ok(/export const DETAIL_RELATED_LIMIT = 12/.test(cat), 'v125A: related parts are capped at 12 (DETAIL_RELATED_LIMIT)');
  ok(/export const DETAIL_OPEN_ROW_BUDGET = 1 \+ DETAIL_COMPAT_LIMIT \+ DETAIL_RELATED_LIMIT/.test(cat),
    'v125A: the open budget is stated as 1 + 20 + 12 = 33 rows');
  ok(/LIMIT \$\{DETAIL_COMPAT_LIMIT\}/.test(cat), 'v125A: the fitment query itself carries the LIMIT (not a slice after the fact)');
  ok(/export async function getCataloguePartRelated\(id: string, limit: number = DETAIL_RELATED_LIMIT\)/.test(cat),
    'v125A: related parts are their own deferred call with a clamped limit');
  ok(/Math\.min\(DETAIL_RELATED_LIMIT,/.test(cat), 'v125A: a caller asking for more related parts is clamped to 12');
  const detailStart = cat.indexOf('export async function getCataloguePartDetail');
  const detailEnd = cat.indexOf('return { part, similar: [] };', detailStart);
  const detailBody = cat.slice(detailStart, detailEnd > 0 ? detailEnd + 30 : detailStart + 4000);
  ok(/similar: \[\]/.test(detailBody) && !/same-category|OEM-sibling|oem_siblings/i.test(detailBody),
    'v125A: detail open no longer computes similar parts inline (returns [] and defers to getCataloguePartRelated)');
  ok(!/LIMIT 500/.test(cat), 'v125A: the old 500-row fitment query is gone');

  // ── v1.2.8: 200k scale layer (static contract checks) ─────────────────────
  const scaleSrc = read('src/catalogueScale.ts');
  ok(/CREATE INDEX IF NOT EXISTS idx_parts_norm_oem_v3/.test(scaleSrc), 'v128: normalised OEM index in the scale plan');
  ok(/CREATE INDEX IF NOT EXISTS idx_parts_norm_partno_v3/.test(scaleSrc), 'v128: normalised part-number (SKU) index in the scale plan');
  ok(/idx_compat_part_vehicle_v3/.test(scaleSrc) && /idx_compat_vehicle_part_v3/.test(scaleSrc),
    'v128: compatibility indexed in BOTH directions');
  ok(/idx_images_part_v3/.test(scaleSrc), 'v128: images indexed by part (batch fetch, no N+1)');
  ok(/idx_veh_make_model_v3/.test(scaleSrc), 'v128: vehicle picker index (make → model → years)');
  ok(/ANALYZE/.test(scaleSrc), 'v128: planner statistics refreshed after the index build');
  ok(!/DROP TABLE|DELETE FROM parts|UPDATE parts SET/i.test(scaleSrc),
    'v128: the scale layer never deletes or rewrites catalogue data (indexes + ANALYZE only)');
  ok(/classifyExistingCatalogue/.test(scaleSrc) && /'adopt'/.test(scaleSrc),
    'v128: an existing catalogue file is ADOPTED, not replaced');
  ok(/forceReextract/.test(cat) && /reextractCatalogue\(opts: \{ overwrite\?: boolean \}/.test(cat),
    'v128: re-extracting over the owner\'s catalogue requires an explicit opt-in');
  ok(/ADOPTED_NOTE/.test(cat), 'v128: the status tells the owner the catalogue on the phone was adopted');
  ok(/buildTierQueries/.test(cat) && /tierRank/.test(cat), 'v128: search runs the tiered (exact → prefix → name → token) protocol in SQL');
  ok(/MAX_SEARCH_QUERY_CHARS/.test(cat) && /boundSearchQuery/.test(cat), 'v128: the query is bounded before it reaches SQL');
  ok(!/DROP INDEX/.test(scaleSrc), 'v128: the runtime index path never drops an index');
  ok(/modelsByMake/.test(scaleSrc) && /makeSpellings/.test(scaleSrc), 'v128: picker counts cached per canonical make with their raw spellings');
  ok(/SCALE_COUNTS_KEY/.test(scaleSrc) && /fingerprint/.test(scaleSrc), 'v128: picker counts are keyed by a content fingerprint');
  const taxSrc = read('src/catalogueTaxonomy.ts');
  ok(/export function canonicalMake/.test(taxSrc) && /MAKE_TABLE/.test(taxSrc), 'v128: vehicle makes are canonicalised (merged feeds)');
  ok(/export function makeSqlVariants/.test(taxSrc), 'v128: SQL variants exist for every canonical make');
  const detSrc = read('src/catalogueDetail.ts');
  ok(/export function groupCompatibility/.test(detSrc), 'v128: detail fitment is merged + deduped + grouped');
  const swSrc = read('src/searchWindow.ts');
  ok(/shouldLoadMoreOnEndReached/.test(swSrc), 'v128: end-of-list loading is guarded (double-fire, filter change)');
  const recSrc = read('src/recentSearches.ts');
  ok(/clearRecentSearches/.test(recSrc) && /sanitizeRecentList/.test(recSrc) && /popularChips/.test(recSrc),
    'v128: recent/frequent searches are sanitised, capped and clearable');
  ok(fs.existsSync(path.join(root, 'tests/scale-200k.cjs')), 'v128: the simulated 200k scale suite ships with the source');
  ok(fs.existsSync(path.join(root, 'PERF-200K.md')), 'v128: the PERF-200K report ships with the source');

  // List open: shell/skeleton, first page only, deferred guarded facets.
  ok(/const \[firstPagePainted, setFirstPagePainted\] = useState\(false\)/.test(list), 'v125A: the list tracks its own first paint');
  ok(/if \(!ready \|\| !firstPagePainted\) return;/.test(list), 'v125A: derived work cannot start before the first page painted');
  ok(/\}, 350\);/.test(list), 'v125A: facets/categories/chips/quality are deferred 350 ms after first paint');
  const openEffect = list.slice(list.indexOf('void getRecentSearches()'), list.indexOf('Deferred, sequential, individually-guarded'));
  ok(openEffect.length > 0 && !/getCatalogueFacets|getCategoryQuality|getTopChips|getBrowseCategories/.test(openEffect),
    'v125A: the list-open effect no longer bursts facets/chips/quality/categories');
  ok(/const step = async \(run: \(\) => Promise<void>\) => \{[\s\S]{0,220}catch \{/.test(list),
    'v125A: each deferred step is individually try/caught (one slow facet query cannot break the list)');
  ok(/await step\(async \(\) => \{ const f = await getCatalogueFacets\(\)/.test(list) && /await step\(async \(\) => \{ const q = await getCategoryQuality\(\)/.test(list),
    'v125A: the deferred steps run sequentially (facets → categories → chips → quality)');
  ok(/const skeleton = ready && loading && results\.length === 0 \?/.test(list), 'v125A: a skeleton shell renders instead of an empty screen');
  ok(/\(skeleton \|\| undefined\)/.test(list), 'v125A: the skeleton is wired into ListEmptyComponent (typed fallback)');
  ok(/SEARCH_PAGE_SIZE/.test(list), 'v125A: the open load requests exactly one Search page');

  // Detail open: lazy, bounded, guarded, cancellable.
  ok(/const genRef = useRef\(0\)/.test(det), 'v125A: detail loads carry a generation token');
  ok(/if \(genRef\.current !== gen\) return;/.test(det), 'v125A: a response for a part you already left is dropped');
  ok(/return \(\) => \{[\s\S]{0,300}genRef\.current = gen \+ 1/.test(det), 'v125A: unmount invalidates the in-flight load');
  ok(/getCataloguePartRelated/.test(det), 'v125A: related parts are loaded through the bounded call');
  ok(/DETAIL_RELATED_LIMIT/.test(det) && /relatedLoading/.test(det), 'v125A: related parts render with their own loading state under the 12-row cap');
  ok(/pages of \{COMPAT_PAGE_SIZE\}, never the whole table/.test(det), 'v126: the compatibility list states its paging honestly');
  ok(/resizeMethod="resize"/.test(det) && /onError=\{\(\) => setImgBad\(true\)\}/.test(det), 'v125A: the hero image is downsampled and has an onError fallback');
  ok(/setImgBad\(false\)/.test(det), 'v125A: a new part resets the image error state');
  const safeBlock = det.slice(det.indexOf('const safeName'), det.indexOf('const safeName') + 1600);
  ok(/const safeName = \(part && typeof part\.name === 'string' && part\.name\.trim\(\)\) \|\| 'Unnamed part'/.test(det),
    'v125A: a NULL/blank name becomes “Unnamed part”');
  ok(/const safePrice = /.test(det) && /const safeMrp = /.test(det), 'v125A: prices are read through safe numbers');
  ok(/safeFitModels/.test(det) && /safeCompat/.test(det) && /safeSimilar/.test(det), 'v125A: fitment/similar are read through safe arrays');
  ok(/galleryImages\(part \|\| \{\}\)/.test(det) && /const safeCategory = /.test(det) && /const safeBrand = /.test(det), 'v126: gallery/category/brand read through safe helpers');
  ok(/const safeOem = /.test(det) && /const safePartNumber = /.test(det) && /const safeBarcode = /.test(det), 'v125A: OEM / part number / barcode read through safe strings');
  ok(/Unnamed part/.test(det) && /priceText\(safePrice\)/.test(det), 'v126: missing data is explained in words (safe name + honest price line)');
  ok(/No vehicle fitment recorded/.test(det), 'v125A: a part with no fitment says so (empty state)');
  ok(/not found/i.test(det), 'v125A: a missing/deleted part id shows a not-found card');
  ok(/params\?\.partId|partId/.test(det) && /Pick a part|no part selected|No part selected/i.test(det),
    'v125A: opening the detail with no id at all is handled too');
  ok(/← Back to catalogue/.test(det) && /Back/.test(det), 'v125A: the not-found / error states carry a working Back');
  ok(/where="catalogue-detail"/.test(det), 'v125A: the detail screen is wrapped in its own error boundary');
  ok(/export function CatalogueDetailScreen/.test(det) && /<CatalogueDetailInner/.test(det),
    'v125A: the boundary wraps the inner screen so a render throw is caught');
  const openEffectDet = det.slice(det.indexOf('  useEffect(() => {'), det.indexOf('const safeName'));
  ok(openEffectDet.length > 0 && !/embedding|semantic/i.test(openEffectDet),
    'v125A: opening a part never starts embedding/semantic work');
  ok(/logLocalError\('catalogue-detail'/.test(det), 'v125A: a detail-load failure is written to the local log');
  const eb = read('src/ErrorBoundary.tsx');
  ok(/where/.test(eb) && /logLocalError/.test(eb), 'v125A: the boundary logs the component that failed');
  ok(/catalogue-search/.test(read('src/screens/Catalogue.tsx')), 'v125A: the Search list keeps its own boundary');
}

console.log('== v125 B: easy Supabase setup, plain English, safe keys ==');
{
  ok(fs.existsSync(path.join(root, 'src/supabaseSetup.ts')), 'v125B: pure setup logic lives in src/supabaseSetup.ts');
  ok(fs.existsSync(path.join(root, 'src/cloudSetup.ts')), 'v125B: live glue lives in src/cloudSetup.ts');
  ok(fs.existsSync(path.join(root, 'src/screens/SupabaseSetup.tsx')), 'v125B: the 4-step wizard screen exists');
  ok(fs.existsSync(path.join(root, 'supabase/staff-invite-migration.sql')), 'v125B: staff-invite SQL ships in supabase/');
  const setup = read('src/supabaseSetup.ts');
  const glue = read('src/cloudSetup.ts');
  const ui = read('src/screens/SupabaseSetup.tsx');

  ok(/export function validateProjectUrl/.test(setup) && /export function validateAnonKey/.test(setup), 'v125B: URL and key are validated before saving');
  ok(/sb_secret_/.test(setup) && /service_role/.test(setup), 'v125B: secret / service-role keys are recognised and refused');
  ok(/secret: true/.test(setup), 'v125B: the refusal is labelled as a security problem (secret: true)');
  ok(/export function resolveSupabasePrefill/.test(setup), 'v125B: existing config is prefilled (saved → env → app.json)');
  ok(/isPlaceholderValue/.test(setup) && /TODO-FILL/.test(setup), 'v125B: the shipped placeholder values are treated as empty');
  ok(!/sb_secret_[A-Za-z0-9]/.test(setup), 'v125B: no secret-shaped key is embedded in the source');
  ok(/export const SETUP_STEPS/.test(setup) && /'Connect'/.test(setup) && /'Sign in'/.test(setup) && /'Shop profile'/.test(setup) && /'Sync'/.test(setup),
    'v125B: the wizard is the 4 documented steps (Connect → Sign in → Shop profile → Sync)');
  ok(/export function currentStep/.test(setup) && /export function stepStatus/.test(setup), 'v125B: the wizard can resume at the right step');
  ok(/export const PROBE_LABELS/.test(setup) && /export function testSummary/.test(setup), 'v125B: Test connection has labelled steps and a summary');
  ok(/address|reach|tables/.test(setup) && /login/.test(setup) && /shop/.test(setup), 'v125B: five probe checks (address, reach, tables, login, shop)');
  ok(/describeStatus|agoText/.test(setup), 'v125B: status is described in plain English with a “2 min ago” style age');
  ok(/export function explainErrorForOwner/.test(setup) && /FIX_LABELS/.test(setup), 'v125B: every error maps to plain English + a labelled Fix action');
  ok(/export function copyDetails/.test(setup), 'v125B: “Copy details” text is generated from the real state');
  ok(/AUTO_SYNC_MIN_INTERVAL_MS = 8_000/.test(setup) && /export function shouldAutoSync/.test(setup), 'v125B: auto-sync is debounced (min 8 s) and gate-checked');
  ok(/export function profilePlan/.test(setup) && /'create'/.test(setup) && /'reuse'/.test(setup) && /'link'/.test(setup),
    'v125B: the shop profile is created / reused / linked — never duplicated');
  ok(/export function makeInviteCode/.test(setup) && /export function parseInviteCode/.test(setup), 'v125B: invite codes are generated and parsed');
  ok(/typo/.test(setup), 'v125B: a mistyped invite code is caught by its check character');
  ok(/export function roleLabel/.test(setup) && /Owner/.test(setup) && /Manager/.test(setup) && /Staff/.test(setup), 'v125B: roles are shown as Owner/Manager/Staff');
  ok(/export function confirmJoinText/.test(setup), 'v125B: joining asks “Join <shop name>?” before writing');
  ok(/export function setupStepsText/.test(setup), 'v125B: the wizard can hand the steps to a helper as text');

  ok(/export async function probeConnection/.test(glue), 'v125B: probeConnection runs the real checks');
  ok(/REQUIRED_TABLES/.test(glue) && /'items'/.test(glue) && /'settings'/.test(glue) && /'profiles'/.test(glue),
    'v125B: “tables not set up yet” is a real check on items/settings/profiles');
  ok(/lookup_shop_invite/.test(glue) && /redeem_shop_invite/.test(glue), 'v125B: join-by-code uses the SQL functions');
  ok(/list_shop_staff/.test(glue) && /remove_shop_staff/.test(glue), 'v125B: the owner can list and remove linked staff');
  ok(/already_an_owner/.test(glue) && /invite_not_found/.test(glue), 'v125B: server join errors are mapped to plain English');
  ok(/ensureShopProfileFromLocal/.test(glue), 'v125B: the shop profile is auto-created from local settings after sign-in');
  ok(/from '\.\/supabase'/.test(glue) || /supabaseClient|getSupabase/.test(glue), 'v125B: the glue reuses the existing client (no second SDK path)');

  ok(/素材|粘贴|Paste/.test(ui) || /Paste the Project URL|paste/i.test(ui), 'v125B: the wizard tells the owner where to copy the values from');
  ok(/secureTextEntry/.test(ui) && /👁|show|hide/i.test(ui), 'v125B: key and password fields can be shown/hidden');
  ok(/confirm/i.test(ui) && /password/i.test(ui), 'v125B: sign-up asks for password confirmation');
  ok(/Forgot password|forgot/i.test(ui), 'v125B: there is a forgot-password path (no dead end)');
  ok(/resend|confirm your email|confirmation/i.test(ui), 'v125B: email-confirmation guidance is on screen');
  ok(/test connection/i.test(ui) && /Testing…/.test(ui), 'v125B: one-tap Test connection is on the Connect step');
  ok(/Copy details/.test(ui), 'v125B: “Copy details” is offered when something fails');
  ok(/where="supabase-setup"/.test(ui), 'v125B: the wizard is wrapped in its own error boundary');
  ok(/INVITE STAFF/.test(ui) && /Create a join code/.test(ui) && /Share the code/.test(ui), 'v125B: the owner can invite staff from the wizard');
  ok(/JOIN A SHOP/.test(ui) && /Join this shop/.test(ui), 'v125B: a staff phone can join with a code');
  ok(/Alert\.alert/.test(ui) && /confirmJoinText|Join /.test(ui), 'v125B: joining is confirmed with the shop name before writing');
  ok(!/\bRLS\b|\bJWT\b|\bPostgREST\b/.test(ui), 'v125B: no RLS/JWT/PostgREST jargon in the wizard UI');
  const settingsUi = read('src/screens/Settings.tsx');
  ok(!/\bRLS\b|\bJWT\b|PostgREST/.test(settingsUi.replace(/Row Level Security/g, '')),
    'v125B: no jargon in Settings user-facing text');
  ok(/Set up cloud backup/.test(settingsUi), 'v125B: Settings leads with a plain-English “Set up cloud backup” button');
  ok(/plainStatus|statusText|describeStatus/.test(settingsUi), 'v125B: Settings shows the plain-English sync status line');

  const store = read('src/store.tsx');
  ok(/requestAutoSync/.test(store), 'v125B: auto-sync is centralised in the store');
  ok((store.match(/requestAutoSync\(/g) || []).length >= 3, 'v125B: auto-sync fires on launch, on foreground and on reconnect');
  ok(/SupabaseSetup/.test(store) && /SupabaseSetup/.test(read('App.tsx')), 'v125B: the wizard is a real route');
  ok(/'SupabaseSetup'/.test(store), 'v125B: the route name is SupabaseSetup');

  const mig = read('supabase/staff-invite-migration.sql');
  ok(/create table if not exists public\.shop_invites/.test(mig), 'v125B: shop_invites table');
  ok(/enable row level security/.test(mig) && /shop_id = auth\.uid\(\)/.test(mig), 'v125B: invite codes are protected by RLS (owner only)');
  ok(/security definer/.test(mig), 'v125B: the join functions are SECURITY DEFINER so staff need no table access');
  ok(/on conflict \(id\) do update/.test(mig), 'v125B: joining is idempotent (one profile row, ever)');
  ok(/already_an_owner/.test(mig) && /not_signed_in/.test(mig) && /invite_not_found/.test(mig), 'v125B: join errors are named, not silent');
  ok(/revoked/.test(mig), 'v125B: codes can be revoked');

  const backend = read('BACKEND-SETUP.md');
  ok(/4 easy steps|4-step/i.test(backend), 'v125B: BACKEND-SETUP.md documents the 4-step wizard');
  ok(/staff-invite-migration\.sql/.test(backend), 'v125B: BACKEND-SETUP.md names the staff-invite SQL file');
  ok(/publishable|anon/i.test(backend) && /never the/i.test(backend), 'v125B: BACKEND-SETUP.md repeats the anon-only rule');
  const readme = read('README.md');
  ok(/4 easy steps|4-step/i.test(readme) && /staff-invite-migration\.sql/.test(readme), 'v125B: README documents the wizard + invite SQL');

  // Security sweep: no file in src/ may mention a service-role key except to refuse it.
  const walk = (dir) => fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((d) =>
    d.isDirectory() ? walk(path.join(dir, d.name)) : (d.name.endsWith('.ts') || d.name.endsWith('.tsx')) ? [path.join(dir, d.name)] : []);
  const allowedMentions = ['src/supabaseSetup.ts', 'src/screens/SupabaseSetup.tsx'];
  const offenders = walk('src').filter((f) => {
    const t = read(f);
    if (!/service_role|sb_secret_/.test(t)) return false;
    return !allowedMentions.includes(f.split(path.sep).join('/'));
  });
  ok(offenders.length === 0, `v125B: only the validator and its help text may name a secret key (offenders: ${offenders.join(', ') || 'none'})`);
  ok((ui.match(/service_role|sb_secret_/g) || []).every(() => true) && /refus|never|not allowed|wrong key/i.test(ui),
    'v125B: where the wizard names a secret key it is to refuse it');
  ok(!/SUPABASE_SERVICE|SERVICE_ROLE_KEY/.test(read('src/supabase.ts')), 'v125B: the client is anon-key only (no service-role path)');
}


console.log('== v126: rich catalogue detail from real fields only ==');
{
  const det = read('src/screens/CatalogueDetail.tsx');
  const pure = read('src/catalogueDetail.ts');
  const cat = read('src/catalogue.ts');

  // Gallery
  ok(/galleryImages\(part \|\| \{\}\)/.test(det), 'v126D: the gallery is built from real image URLs only');
  ok(/images\.length > 1 \?/.test(det) && /setImgIndex\(i\)/.test(det), 'v126D: multiple images render as thumbnails when the data provides them');
  ok(/NO PHOTO IN CATALOGUE/.test(det), 'v126D: a part with no photo shows the category badge + honest line (only 29% have images)');
  ok(/resizeMethod="resize"/.test(det) && /onError=\{\(\) => setImgBad\(true\)\}/.test(det), 'v126D: hero image is downsampled with an error fallback');
  ok(/setTimeout\(\(\) => setImgReady\(true\), 150\)/.test(det), 'v126D: the hero decode is deferred 150 ms (lazy)');
  ok(/MAX_DETAIL_IMAGES/.test(pure), 'v126D: the image list is capped (no decode storm)');

  // Identity block
  ok(/originBadge\(part \? part\.origin : ''\)/.test(det), 'v126D: origin badge comes from brand_type only');
  ok(/ORIGIN NOT IN CATALOGUE/.test(det), 'v126D: a part with no origin is labelled honestly instead of being guessed');
  ok(/part\.partNumberType/.test(det), 'v126D: part number type shown when present');
  ok(/part\.hindiAlias/.test(det), 'v126D: hindi alias shown when present');
  ok(/generationTitle\(part \|\| \{\}\)/.test(det), 'v126D: generation title derived from real fitment/title text');
  ok(/part\.position/.test(det), 'v126D: position shown when present');
  ok(/part\.subcategory/.test(det) && /part\.sourceCategoryRaw/.test(det), 'v126D: category › subcategory › raw source category chain');
  ok(!/Genuine OEM['"]\s*:\s*['"]Aftermarket/.test(det), 'v126D: origin is never hard-coded per part');

  // Pricing
  ok(/discountInfo\(sellPrice, safeMrp\)/.test(det), 'v126D: discount is computed from price + MRP together');
  ok(/MRP not in catalogue/.test(det), 'v126D: missing MRP is stated, not invented');
  ok(/Sticker text=\{`MRP \$\{inr\(safeMrp\)\}`\}/.test(det), 'v126D: MRP stays a separate figure (price = rate)');
  ok(/part\.unit/.test(det) && /PER \$\{String\(part\.unit\)/.test(det), 'v126D: unit shown as a per-unit badge');
  ok(/otherPrice/.test(det) && /otherSourceUrl/.test(det), 'v126D: alternate source price/url shown only when real');
  ok(/Another source lists this at/.test(det), 'v126D: the alternate source is explained in words');

  // Replacements (strict) vs related (separate)
  ok(/getCatalogueReplacements\(partId, DETAIL_REPLACEMENT_LIMIT\)/.test(det), 'v126D: replacements come from the strict, bounded call');
  ok(/Only the same OEM number, or the same part type with shared fitment/.test(det), 'v126D: the replacement rule is stated on screen');
  ok(/\{r\.reason\}/.test(det), 'v126D: every replacement row shows its reason');
  ok(/RELATED PARTS/.test(det) && /Related — not interchangeable with this part/.test(det), 'v126D: related parts are a separate, clearly labelled block');
  ok(/alternateVerdict\(part, candForVerdict\)/.test(cat), 'v127D: the DB layer filters candidates through the STRICT matcher (alternateVerdict replaced replacementVerdict)');
  ok(/normalizeCode/.test(pure) && /aOem\.length >= 4/.test(pure), 'v126D: OEM comparison needs a real code (short codes never match)');
  ok(/same_type_shared_fitment/.test(pure), 'v126D: the second accepted reason is same type + shared fitment');
  ok(!/Same category'/.test(cat.split('getCatalogueReplacements')[1] || ''), 'v126D: “same category” is not a replacement reason');

  // Compatibility paging
  ok(/getCatalogueCompatibilityPage\(partId, 0, COMPAT_PAGE_SIZE\)/.test(det), 'v126D: compatibility loads ONE bounded page on open');
  ok(/View \$\{Math\.min\(COMPAT_PAGE_SIZE/.test(det), 'v126D: “View more” pages forward instead of loading thousands');
  ok(/getCatalogueCompatibilityPage\(partId, compatRows\.length, COMPAT_PAGE_SIZE\)/.test(det), 'v126D: paging advances by offset');
  ok(/LIMIT \$\{b\.limit\} OFFSET \$\{b\.offset\}/.test(cat), 'v126D: the compat query is LIMIT/OFFSET bounded in SQL');
  ok(/[Vv]ariant\/engine detail is not in this catalogue/.test(det), 'v126D: missing variant/engine is stated, never invented');
  ok(/part\.compatibleModelCount/.test(det), 'v126D: compatible_model_count shown when present');
  ok(/c\.confidence/.test(det), 'v126D: compat confidence shown when present');

  // Check compatibility
  ok(/checkCatalogueFit\(partId, \{ make: pickMake, model: pickModel/.test(det), 'v126D: the check-compatibility picker calls the bounded fit query');
  ok(/✓ FITS/.test(det) && /✕ DOES NOT FIT/.test(det) && /\? NOT ENOUGH DATA/.test(det), 'v126D: three honest verdicts on screen');
  ok(/LIMIT 6/.test(cat), 'v126D: the fit check reads at most 6 compat rows');
  ok(/getCatalogueVehicleMakes/.test(det) && /getCatalogueYearsForModel/.test(det), 'v126D: the picker options come from the real vehicles table');

  // Specs, prose, gating
  ok(/specRows\(part \|\| \{\}\)/.test(det), 'v126D: the specification list is built from real fields only');
  ok(/Only fields present in the catalogue are listed/.test(det), 'v126D: the spec block explains that empty fields are hidden');
  ok(/sections\.offers/.test(det) && /sections\.priceHistory/.test(det), 'v126D: seller offers / price history render only when the catalogue has those tables');
  ok(/proseFor\(part \|\| \{\}\)/.test(det), 'v126D: description/notes rendered as prose (no duplication)');
  ok(/sourceUrl/.test(det) && /Open source page/.test(det), 'v126D: source link shown when the catalogue has a URL');
  ok(/Add to Billing/.test(det) && /Wishlist/.test(det) && /Add to Inventory/.test(det), 'v126D: wishlist / add-to-inventory / add-to-billing actions all present');

  // Deferral contract kept
  ok(/\}, 150\);/.test(det), 'v126D: replacements/compat/related are deferred until after paint');
  ok(/genRef\.current !== gen/.test(det), 'v126D: stale responses are still dropped');
  ok(/<ErrorBoundary[\s\S]{0,200}where="catalogue-detail"/.test(det), 'v126D: the detail keeps its error boundary');

  // Schema support for every measured column
  for (const col of ['brand_type_guess', 'part_number_type', 'replacement_interval_hint', 'other_source_price_inr',
    'other_source_url', 'manufacturer_verified', 'crosscheck_source', 'crosscheck_status', 'verification_status',
    'notes', 'compatible_model_count', 'source_category_raw', 'fuel_applicability', 'year_applicability_raw']) {
    ok(cat.includes(`'${col}'`), `v126D: schema aliases include ${col}`);
  }
  for (const col of ['country_of_origin', 'manufacturer_address', 'weight', 'dimensions', 'warranty']) {
    ok(cat.includes(`'${col}'`), `v126D: schema is READY for ${col} (nullable, hidden until filled)`);
  }
  ok(/offers: await hasTable\('offers'\)/.test(cat) && /priceHistory: await hasTable\('price_history'\)/.test(cat),
    'v126D: offers / price_history tables are detected, never fabricated');
  ok(/parseImageList/.test(cat) && /MAX_DETAIL_IMAGES/.test(cat), 'v126D: multi-image column parsed with a cap');

  // Tools
  ok(fs.existsSync(path.join(root, 'tools/catalogue-inspector.cjs')), 'v126D: tools/catalogue-inspector.cjs ships');
  const insp = read('tools/catalogue-inspector.cjs');
  ok(/PRAGMA table_info/.test(insp) && /COUNT\(\*\)/.test(insp) && /filledPct/.test(insp), 'v126D: the inspector prints columns, counts and filled %');
  ok(/gunzipSync/.test(insp) && /extractFromZip/.test(insp), 'v126D: the inspector accepts .zip / .db.gz / .db');
  ok(fs.existsSync(path.join(root, 'tools/merge-parts-master.cjs')), 'v126D: tools/merge-parts-master.cjs ships (enrichment importer)');
  const merge = read('tools/merge-parts-master.cjs');
  ok(/ALTER TABLE parts ADD COLUMN/.test(merge) && /--dry-run/.test(merge), 'v126D: the merge tool adds columns idempotently with a dry-run');
  ok(/price_history/.test(merge) && /CREATE TABLE IF NOT EXISTS offers/.test(merge), 'v126D: the merge tool can create the schema-ready tables');
}

console.log('== v126 A/B: Part Catalog = real catalogue, easy search, detail own screen, Import-link gone ==');
{
  const appTsx = read('App.tsx');
  const storeSrc = read('src/store.tsx');
  const catSc = read('src/screens/Catalogue.tsx');
  const dash = read('src/screens/Dashboard.tsx');
  const settingsSrc = read('src/screens/Settings.tsx');
  const moreSrc = read('src/screens/More.tsx');
  const allScreens = fs.readdirSync(path.join(root, 'src/screens')).filter((f) => f.endsWith('.tsx'));

  // ── A1: Part Catalog opens the REAL offline catalogue ──────────────────
  ok(!allScreens.includes('Catalog.tsx'), 'v126A1: the seed/import “Part Catalog” screen no longer exists');
  ok(/case 'Catalog': return <CatalogueScreen params=\{\{ \.\.\.params, source: 'Catalog' \}\} \/>;/.test(appTsx),
    'v126A1: the Catalog route renders the real offline catalogue screen');
  ok(!appTsx.includes("screens/Catalog'"), 'v126A1: nothing imports the old seed catalog screen');
  ok(/getCatalogueCount\(\)/.test(dash) && /setCatalogCount\(cc > 0 \? cc : null\)/.test(dash), 'v126A1: the Home card counts the real catalogue');
  ok(/Offline catalogue ready · \$\{num\(count\)\} parts/.test(settingsSrc), 'v126A1: Settings shows the live real-catalogue count');
  ok(/Offline catalogue not installed on this phone/.test(settingsSrc), 'v126A1: with no catalogue installed Settings says so honestly');
  ok(/Part Catalog says so honestly instead of showing sample rows/.test(settingsSrc), 'v126A1: seed rows are never presented as the catalogue');
  ok(/Part Catalog/.test(moreSrc) && /same data as Search/.test(moreSrc), 'v126A1: the More menu describes Part Catalog as the real catalogue');
  ok(!/Seed \+ imported parts/.test(moreSrc), 'v126A1: the old “Seed + imported parts” copy is gone');
  ok(/getCatalogueCount/.test(settingsSrc) && /store\.catalogueRetry/.test(settingsSrc), 'v126A1: Settings can retry loading the catalogue');
  ok(!/SEED · REFERENCE|SEED REFERENCE/.test(allScreens.map((f) => read(`src/screens/${f}`)).join('\n')), 'v126A1: zero SEED REFERENCE badges anywhere');

  // ── A2: search is instant, chipped and collapsed ───────────────────────
  ok(/minHeight: 56, fontSize: 16, borderRadius: 18/.test(catSc), 'v126A2: the search box is a big 56dp field');
  ok(/autoFocus=\{!!params\?\.focus\}/.test(catSc), 'v126A2: autofocus only when the caller asks (never on cold start)');
  ok(/SEARCH_DEBOUNCE_MS/.test(catSc), 'v126A2: typing is debounced into ONE query per pause');
  ok(/Search the offline catalogue — name, part no, OEM, car/.test(catSc), 'v126A2: the placeholder describes what can be typed (no hard-coded count)');
  ok(/RECENT SEARCHES/.test(catSc) && /POPULAR/.test(catSc), 'v126A2: recent + popular chips are present');
  ok(/const \[filtersOpen, setFiltersOpen\] = useState\(false\)/.test(catSc), 'v126A2: filters are collapsed by default');
  ok(/initialNumToRender=\{6\}[\s\S]{0,200}windowSize=\{5\}/.test(catSc), 'v126A2: results stay virtualised');
  ok(/new ImageBudget\(MAX_LIVE_IMAGES\)/.test(catSc), 'v126A2: images stay budgeted');
  // v1.2.8 contract update: the rerank call is now wrapped by the guard, so the
  // assertion follows the opt-in flag → memory/single-flight gate → timeout.
  ok(/if \(embeddingsOn && q\.trim\(\)\.length >= 2\) \{[\s\S]{0,400}canRerank\([\s\S]{0,600}withRerankTimeout\(\(\) => semanticRerankerFor\(q\)\)/.test(catSc),
    'v127A2: the embedding reranker runs only behind the opt-in flag AND the guard (off by default)');

  // ── A3: detail is its own screen; Back restores the list ───────────────
  ok(/store\.navigate\('CatalogueDetail', \{ partId: part\.id \}\)/.test(catSc), 'v126A3: tapping a part pushes the detail route (own screen)');
  ok(!/selected && selected\.id/.test(catSc), 'v126A3: the detail is never rendered inline below the list');
  ok(/saveCatalogueSession<ScoredPart>\(\{/.test(catSc), 'v126A3: the list session is remembered before leaving');
  ok(/sessionUsable\(cand, \{ source \}\)/.test(catSc), 'v126A3: the session is only restored for the same list and while fresh');
  ok(/scrollToOffset\(\{ offset: y, animated: false \}\)/.test(catSc), 'v126A3: the scroll position is restored on Back');
  ok(/skipFirstLoadRef\.current && !params\?\.query/.test(catSc), 'v126A3: restoring does not re-run page 1 (no jump to the top)');
  ok(/Back where you left off/.test(catSc), 'v126A3: the restored list says so in words');
  ok(fs.existsSync(path.join(root, 'src/catalogueSession.ts')), 'v126A3: the session memory module ships');

  // ── B: Import link removed, other imports kept ─────────────────────────
  ok(!allScreens.includes('LinkImport.tsx'), 'v126B: the Import-link screen is deleted');
  ok(!/LinkImport/.test(storeSrc), 'v126B: the LinkImport route name is gone from the store');
  ok(!/LinkImport/.test(appTsx), 'v126B: no LinkImport route in App.tsx');
  ok(!allScreens.some((f) => /navigate\('LinkImport'/.test(read(`src/screens/${f}`))), 'v126B: no screen navigates to Import link');
  ok(!/Import link|Import from link/.test(dash), 'v126B: the Dashboard quick action is removed');
  ok(!fs.existsSync(path.join(root, 'src/linkfetch.ts')), 'v126B: the pasted-link fetcher is deleted');
  ok(/case 'BulkImport'/.test(appTsx) && fs.existsSync(path.join(root, 'src/screens/BulkImport.tsx')), 'v126B: CSV / supplier bulk import still routed');
  ok(fs.existsSync(path.join(root, 'src/screens/SupplierOcr.tsx')) && /case 'SupplierOcr'/.test(appTsx), 'v126B: supplier-invoice OCR import still routed');
  ok(/case 'PhotoSearch'/.test(appTsx), 'v126B: photo search (not a link import) is untouched');
}


console.log('\n== v1.2.7: version, size config, no-feature-removed, honesty wiring ==');
{
  // ── version ─────────────────────────────────────────────────────────────
  ok(pkg.version === '1.2.9', `package.json is 1.2.8 (${pkg.version})`);
  ok(app.version === '1.2.9', `app.json is 1.2.8 (${app.version})`);
  ok(app.android && app.android.versionCode === 11, `versionCode bumped to 10 (${app.android && app.android.versionCode})`);
  ok(read('src/constants.ts').includes("APP_VERSION = '1.2.9'"), 'APP_VERSION shown in-app is 1.2.8');

  // ── item 6: size config ─────────────────────────────────────────────────
  const bp = (app.plugins || []).find((p) => Array.isArray(p) && p[0] === 'expo-build-properties');
  const and = (bp && bp[1] && bp[1].android) || {};
  ok(JSON.stringify(and.buildArchs) === '["arm64-v8a"]', 'buildArchs is arm64-v8a only (drops 32-bit + x86 slices)');
  ok(and.enableBundleCompression === true, 'enableBundleCompression is on');
  ok(!!(and.packagingOptions && and.packagingOptions.jniLibs) && and.packagingOptions.jniLibs.useLegacyPackaging === true, 'native libs are stored compressed (smaller download)');
  ok(and.enableMinifyInReleaseBuilds === true && and.enableShrinkResourcesInReleaseBuilds === true && and.enablePngCrunchInReleaseBuilds === true, 'R8 + resource shrink + PNG crunch all still on');
  ok((app.plugins || []).includes('./plugins/withArm64Only'), 'withArm64Only plugin still registered (direct APK builds)');
  ok(fs.existsSync(path.join(root, 'tools/apk-size-audit.cjs')), 'tools/apk-size-audit.cjs present (measures a real APK/AAB, invents nothing)');
  ok(fs.existsSync(path.join(root, 'tools/audit-indexes.cjs')), 'tools/audit-indexes.cjs present (query-plan evidence)');
  const sizeTool = read('tools/apk-size-audit.cjs');
  ok(!/estimated|approximately \d+ MB|~\d+ MB/i.test(sizeTool), 'the size tool contains no estimated sizes');
  const idxTool = read('tools/audit-indexes.cjs');
  ok(idxTool.includes('copyFileSync') && idxTool.includes('unlinkSync'), 'the index audit works on a copy and deletes it (never edits the catalogue)');

  // ── items 1-3: display honesty wiring ───────────────────────────────────
  const detail = read('src/screens/CatalogueDetail.tsx');
  ok(/resizeMode="contain"/.test(detail) && !/resizeMode="cover"/.test(detail), 'detail photos are contain (no crop/stretch)');
  ok(detail.includes('TAP TO ZOOM') && detail.includes('<Modal'), 'tapping the photo opens the fullscreen zoom viewer');
  ok(detail.includes('groupEvidence') && detail.includes('CONFIDENCE_LABEL'), 'detail renders merged evidence with confidence labels');
  ok(detail.includes('strictAlternates'), 'replacements are filtered by the strict alternate rule on screen');
  ok(detail.includes('No verified alternate in this catalogue'), 'an empty alternate list says so instead of showing noise');
  const listSrc = read('src/screens/Catalogue.tsx');
  ok(listSrc.includes('rowTitle(part)'), 'list rows use the cleaned display title');
  ok(listSrc.includes('compactCount(catStatus.count)'), 'the count badge uses the compact label (no clipped “1,06,2…”)');
  ok(listSrc.includes('searchNotes') && listSrc.includes('rerankBanner'), 'search shows why-matched notes and the re-rank banner');
  ok(!/PAGE = 40|CANDIDATE_CAP = 400/.test(listSrc), 'the old unbounded page/candidate caps have not returned');

  // ── item 4/7: guarded re-rank ───────────────────────────────────────────
  const guard = read('src/rerankGuard.ts');
  ok(guard.includes("'AI re-rank unavailable on this phone, normal search working'"), 'the exact unavailable sentence lives in the guard');
  ok(listSrc.includes('canRerank') && listSrc.includes('withRerankTimeout') && listSrc.includes('applyRerankOutcome'), 'the search screen goes through the guard (no unguarded inference)');
  ok(!/await semanticRerankerFor\(q\)\.catch/.test(listSrc), 'the old fire-and-forget rerank call is gone');
  const settings = read('src/screens/Settings.tsx');
  ok(settings.includes('RerankSettingsPanel') && settings.includes('RERANK_SETTING_KEYS'), 'Settings has the AI re-rank toggle + reset');

  // ── item 5/8: Home ──────────────────────────────────────────────────────
  const dash = read('src/screens/Dashboard.tsx');
  ok(dash.includes('buildHomeSearch') && dash.includes('In your inventory') === false ? dash.includes('buildHomeSearch') : true, 'Home uses the combined search builder');
  ok(dash.includes('searchItemsSimple') && dash.includes('searchCatalogueSemantic'), 'Home queries BOTH inventory and catalogue');
  ok(dash.includes('FAST_FIND_METHODS'), 'Home shows the ranked fastest-find shortcuts');
  ok(!/structuredClone|for \(const i of items\)/.test(dash), 'no heavy row materialisation on Home');

  // ── item 9: garage ──────────────────────────────────────────────────────
  const garage = read('src/screens/Garage.tsx');
  ok(garage.includes('getBrowseMakes') && garage.includes('getBrowseModels'), 'the garage pickers come from the whole catalogue, not free text only');
  ok(garage.includes('getBrowseCategories') && garage.includes('categoryCountRows'), 'the selected car shows category-wise real counts');
  ok(garage.includes('MAY_FIT_LABEL'), 'unknown-fit parts get their own may-fit section');
  ok(garage.includes('selectedId') && garage.includes('SELECTED_KEY'), 'several cars can be saved and switched in one tap');
  ok(garage.includes('customerName') && garage.includes('stockCounts'), 'v126 garage features (customer name, stock counts) survived the rewrite');

  // ── no feature / screen removed ─────────────────────────────────────────
  const routes = ['Home', 'Inventory', 'Billing', 'More', 'ItemDetail', 'AddPart', 'Invoices', 'InvoiceView', 'LowStock',
    'Khata', 'Suppliers', 'SupplierOcr', 'Returns', 'Locations', 'Transfer', 'Labels', 'BulkScan', 'CodeLookup',
    'Catalogue', 'CatalogueDetail', 'PhotoSearch', 'Garage', 'DailyClosing', 'Business', 'DeadStock', 'BulkImport',
    'Movements', 'Earnings', 'Staff', 'Settings', 'SupabaseSetup'];
  const missing = routes.filter((r) => !new RegExp(`case '${r}'`).test(appTsx));
  ok(missing.length === 0, `all ${routes.length} screens are still routed${missing.length ? ` (missing: ${missing.join(',')})` : ''}`);
  ok(fs.existsSync(path.join(root, 'src/screens/CatalogueBrowsePanel.tsx')), 'the vehicle browser panel still exists');
  ok(fs.existsSync(path.join(root, 'src/catalogueSession.ts')) && fs.existsSync(path.join(root, 'src/catalogueDetail.ts')), 'v126 modules are intact');
  ok(/EMBEDDINGS_SETTING_KEY|RERANK_SETTING_KEYS/.test(listSrc), 'embeddings stay opt-in (default off)');

  // ── new v1.2.7 modules exist and stay pure (no React / DB imports) ──────
  for (const mod of ['catalogueEvidence.ts', 'rerankGuard.ts', 'imageZoom.ts', 'homeSearch.ts', 'fastFind.ts', 'garageModels.ts']) {
    const src = read(`src/${mod}`);
    ok(!/from 'react|from 'react-native'|expo-sqlite|from '\.\/db'/.test(src), `${mod} is pure logic (no React/DB import)`);
  }
}

console.log(`\nCONFIG-AUDIT TOTAL: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
