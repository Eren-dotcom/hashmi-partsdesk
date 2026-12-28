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

console.log('== version consistency (1.1.3 everywhere) ==');
ok(pkg.version === '1.1.3', `package.json version = ${pkg.version}`);
ok(app.version === '1.1.3', `app.json version = ${app.version}`);
ok(Number.isInteger(app.android?.versionCode) && app.android.versionCode >= 4, `android versionCode = ${app.android?.versionCode}`);
ok(/expoConfig\??\.version/.test(read('App.tsx')), 'in-app version display reads expoConfig.version');

console.log('== config plugins (standalone prebuild parity) ==');
const pluginNames = (app.plugins || []).map((pl) => (Array.isArray(pl) ? pl[0] : pl));
for (const required of ['expo-camera', 'expo-image-picker', 'expo-splash-screen']) {
  ok(pluginNames.includes(required), `plugin declared: ${required}`);
}
for (const name of pluginNames) {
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
const pin = read('src/screens/PinGate.tsx');
ok(pin.includes('hashmi_pin_lock_until'), 'PIN lockout persisted across restarts (PinGate.tsx)');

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
ok(read('src/constants.ts').includes("APP_VERSION = '1.1.3'"), 'APP_VERSION bumped to 1.1.3');
ok(read('src/screens/Dashboard.tsx').includes('settings?.shopName'), 'dashboard greeting prefers shop name (never email)');
ok(read('src/db.ts').includes("DELETE FROM outbox WHERE table_name='part_catalog' AND record_id LIKE 'seed-%'"), 'seed outbox purge present (upgrade-safe)');
ok(read('src/screens/More.tsx').includes("route: 'Catalog'"), 'More hub has a Catalog tile');
ok(read('src/screens/Inventory.tsx').includes("navigate('Catalog'"), 'seed catalog hits are tappable (Inventory)');

console.log(`\nCONFIG-AUDIT TOTAL: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
