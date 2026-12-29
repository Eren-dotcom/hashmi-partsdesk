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
  ok(ps.includes('ocrImageSmart'), 'Photo Search uses offline-first OCR');
  ok(ps.includes('CANDIDATES READ FROM THE LABEL'), 'Photo Search review shows selectable candidates');
  ok(ps.includes('setManualText(res.rawText)'), 'Photo Search OCR text lands in the EDITABLE review field (never auto-saved)');
  ok(ps.includes('Devanagari'), 'Photo Search offers Hindi Devanagari script');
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

console.log('== version consistency (1.2.1 everywhere) ==');
ok(pkg.version === '1.2.1', `package.json version = ${pkg.version}`);
ok(app.version === '1.2.1', `app.json version = ${app.version}`);
ok(Number.isInteger(app.android?.versionCode) && app.android.versionCode >= 6, `android versionCode = ${app.android?.versionCode}`);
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
ok(read('src/screens/Settings.tsx').includes('SeedCatalogControls'), 'Settings: clear-seed / re-seed controls');
ok(read('src/screens/Catalog.tsx').includes('SEED · REFERENCE'), 'Catalog UI labels seed rows');
ok(read('src/screens/Catalog.tsx').includes('lookupDraft'), 'codeless seed rows add via AddPart review draft');

console.log('== secrets / placeholders ==');
ok(String(app.extra?.supabaseUrl || '').startsWith('TODO-FILL'), 'app.json Supabase URL is an obvious placeholder (treated unconfigured)');
let secretHit = false;
const walk = (d) => {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) { if (e.name !== 'node_modules') walk(p); }
    else if (/\.(ts|tsx|js|json|sql|md)$/.test(e.name)) {
      if (/service_role|service-role-secret/i.test(fs.readFileSync(p, 'utf8'))) { console.log('   secret hit in', path.relative(root, p)); secretHit = true; }
    }
  }
};
walk(path.join(root, 'src')); walk(path.join(root, 'supabase'));
ok(!secretHit, 'no service_role/secret key anywhere in src or supabase SQL');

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
for (const f of ['src/screens/Billing.tsx', 'src/screens/Dashboard.tsx', 'src/screens/AddPart.tsx', 'App.tsx']) {
  ok(read(f).includes("navigate('CodeLookup'"), `unknown scan routes to CodeLookup: ${f}`);
}
ok((read('src/screens/Dashboard.tsx').match(/<SearchInline/g) || []).length === 1, 'dashboard has a single search box');
ok(!read('src/screens/AddPart.tsx').includes('{{make}}'), 'no literal {{make}} in AddPart');
ok(read('src/screens/AddPart.tsx').includes('placeholder="e.g. 850"'), 'money placeholders are labelled examples');
ok(!read('src/screens/AddPart.tsx').includes('placeholder="850"'), 'no fake-looking bare 850 placeholder');
ok(read('src/constants.ts').includes("APP_VERSION = '1.2.1'"), 'APP_VERSION bumped to 1.2.1');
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
ok(read('src/components.tsx').includes('PlusJakartaSans_800ExtraBold'), 'design system uses Plus Jakarta Sans headings');
ok(read('src/components.tsx').includes('ScrollView'), 'ModalSheet children scroll (no modal overlap)');
ok(read('src/components.tsx').includes('borderRadius: 20'), 'cards are large-radius premium');
ok(read('App.tsx').includes('PlusJakartaSans_700Bold'), 'App loads Plus Jakarta Sans');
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
  ok(app.splash && app.splash.image === './assets/hashmi-logo.png' && app.splash.backgroundColor === '#0D0D0F', 'native splash uses approved logo on deep black');
  const splashPlugin = (app.plugins || []).find((p) => Array.isArray(p) && p[0] === 'expo-splash-screen');
  ok(!!splashPlugin && splashPlugin[1].image === './assets/hashmi-logo.png' && splashPlugin[1].backgroundColor === '#0D0D0F', 'expo-splash-screen plugin wired to approved logo');
  ok(app.android && app.android.adaptiveIcon && app.android.adaptiveIcon.foregroundImage === './assets/hashmi-logo.png', 'adaptive icon uses approved logo');
  ok(app.version === '1.2.1' && app.android.versionCode === 6, 'version stays v1.2.1 (no bump in this patch)');
  const consts = read('src/constants.ts');
  ok(consts.includes("bg: '#FAFAF7'") && consts.includes("black: '#0D0D0F'") && consts.includes("lime: '#C8FF00'") && consts.includes("purple: '#7C3AED'"), 'board palette exact (off-white/lime/deep black/purple)');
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
  ok(appTsx.includes('accessibilityRole="tab"'), 'pill nav tabs expose tab role/selected state');
  const storeTsx = read('src/store.tsx');
  ok(storeTsx.includes('retryBoot') && storeTsx.includes('bootError') && storeTsx.includes("setBootStage('database')"), 'store reports boot stages + honest error');
  const dash = read('src/screens/Dashboard.tsx');
  ok(dash.includes('variant="black"') && dash.includes('accessibilityLabel="Scan part to stock in"'), 'Dashboard scan action uses shared black scan button');
  ok(dash.includes('bg={COLORS.black} fg={COLORS.white}'), 'Quick Actions: Scan tile black (board)');
  const cat = read('src/screens/Catalogue.tsx');
  ok(cat.includes('title="Add +"'), 'Catalogue cards use board Add + pill CTA');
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

console.log(`\nCONFIG-AUDIT TOTAL: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
