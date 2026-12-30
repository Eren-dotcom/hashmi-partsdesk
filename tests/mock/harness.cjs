// ── A–Z mock-run harness (v1.2.7 audit) ─────────────────────────────────────
// Compiles the app's real TypeScript to CJS, installs the module mocks, gives
// the screens a fake store (navigation + toasts recorded) over a REAL SQLite
// database (better-sqlite3 through an expo-sqlite shim), and renders screens
// with the headless runtime so buttons can actually be pressed.
//
// Usage from a test script:
//   const H = require('./mock/harness.cjs');
//   await H.boot();                       // compile + mocks + fresh DB
//   const s = await H.render('Dashboard');
//   H.press(s, /Scan/);
//   await H.settle(s);

'use strict';

const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const root = path.join(__dirname, '..', '..');
const buildDir = path.join(__dirname, 'build');
// tsc keeps the repo-relative layout (App.tsx sits at the root), so compiled
// app code lands in build/src and App.js in build/.
const codeDir = path.join(buildDir, 'src');
const rt = require('./runtime.cjs');

let booted = false;
let screenSeq = 0;
let mock;   // mocks.cjs (loaded after install so its `react` module is the mock)

function compile() {
  fs.rmSync(buildDir, { recursive: true, force: true });
  fs.mkdirSync(buildDir, { recursive: true });
  const files = [
    'App.tsx',
    ...fs.readdirSync(path.join(root, 'src')).filter((f) => /\.tsx?$/.test(f)).map((f) => `src/${f}`),
    ...fs.readdirSync(path.join(root, 'src/screens')).filter((f) => /\.tsx?$/.test(f)).map((f) => `src/screens/${f}`),
  ];
  execSync(
    `npx tsc ${files.join(' ')} --ignoreConfig --outDir "${buildDir}" --module commonjs --target es2020 `
    + '--moduleResolution bundler --esModuleInterop --skipLibCheck --jsx react-jsx --jsxImportSource react --types node',
    { cwd: root, stdio: 'pipe' },
  );
  // expo-sqlite shim → real SQLite file, same contract as tests/run-db-tests.cjs
  const shimDir = path.join(buildDir, 'node_modules', 'expo-sqlite');
  fs.mkdirSync(shimDir, { recursive: true });
  fs.writeFileSync(path.join(shimDir, 'package.json'), JSON.stringify({ name: 'expo-sqlite', version: '0.0.0-mock', main: 'index.js' }));
  fs.writeFileSync(path.join(shimDir, 'index.js'), `
const Database = require('better-sqlite3');
const registry = globalThis.__HASHMI_MOCK_DBS || (globalThis.__HASHMI_MOCK_DBS = new Map());
function wrap(db) {
  return {
    execAsync: async (sql) => { db.exec(sql); },
    getAllAsync: async (sql, params = []) => db.prepare(sql).all(...(params || [])),
    getFirstAsync: async (sql, params = []) => db.prepare(sql).get(...(params || [])) ?? null,
    runAsync: async (sql, params = []) => { const i = db.prepare(sql).run(...(params || [])); return { changes: i.changes, lastInsertRowId: Number(i.lastInsertRowid) }; },
    withTransactionAsync: async (fn) => { db.exec('BEGIN'); try { await fn(); db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); throw e; } },
    closeAsync: async () => {},
  };
}
exports.openDatabaseAsync = async (name) => {
  const key = name || 'mock.db';
  if (!registry.has(key)) {
    // BOOT ISOLATION: every boot() gets its own file, so a stale DB from an
    // earlier run can never leak rows into this run's assertions.
    const dir = globalThis.__HASHMI_MOCK_DB_DIR || __dirname;
    const file = key === ':memory:' ? ':memory:' : (globalThis.__HASHMI_MOCK_DB_FILE || require('path').join(dir, key));
    registry.set(key, wrap(new Database(file)));
  }
  return registry.get(key);
};
exports.__wrap = wrap;
exports.__registry = registry;
`);
  if (!fs.existsSync(path.join(buildDir, 'node_modules', 'better-sqlite3'))) {
    fs.symlinkSync(path.join(root, 'node_modules', 'better-sqlite3'), path.join(buildDir, 'node_modules', 'better-sqlite3'), 'dir');
  }
}

function buildStore(opts) {
  const o = opts || {};
  const state = {
    route: o.route || 'Home',
    params: o.params || {},
    navigations: [],
    toasts: [],
    version: 0,
    isOwner: o.isOwner === false ? false : true,
    user: o.isOwner === false ? { id: 'staff-1', name: 'Ramesh', role: 'staff' } : { id: 'owner', name: 'Hashmi', role: 'owner' },
    lang: o.lang || 'en',
    settings: {
      shopName: 'Hashmi Auto Parts', ownerName: 'Hashmi', phone: '9876543210', address: 'Shop 4, MG Road',
      city: 'Pune', state: 'Maharashtra', gstin: '', upiId: o.upiId === undefined ? 'hashmi@upi' : o.upiId,
      intraState: true, language: 'en', ocrApiKey: '', supabaseUrl: '', supabaseAnonKey: '',
      ...(o.settings || {}),
    },
    catalogueStatus: o.catalogueStatus || { stage: 'ready', progress: 1, count: 106227, error: '', marker: 'mock' },
    catalogueFilters: {},
    syncStatus: {
      state: 'pending', pending: 0, lastSyncAt: 0, message: '',
      configured: !!o.configured, signedInEmail: o.signedInEmail || null, stuck: 0, lastError: '',
      ...(o.syncStatus || {}),
    },
    scanner: null,
    cart: [],
    ready: true,
    bootStage: 'ready',
    bootProgress: 1,
    bootError: null,
    onboardingSeen: o.onboardingSeen === undefined ? true : o.onboardingSeen,
    toastMsg: null,
    toastKey: 0,
    syncReports: [],
  };
  const bump = () => { state.version += 1; rt.setDirty(); };
  const store = {
    __state: state,
    t: (k) => k,
    get ready() { return state.ready; },
    get bootStage() { return state.bootStage; },
    get bootProgress() { return state.bootProgress; },
    get bootError() { return state.bootError; },
    retryBoot: () => { state.bootStage = 'starting'; bump(); },
    continueAfterBootError: () => { state.bootError = null; state.ready = true; bump(); },
    get onboardingSeen() { return state.onboardingSeen; },
    completeOnboarding: async () => { state.onboardingSeen = true; bump(); },
    get route() { return state.route; },
    get params() { return state.params; },
    get navDepth() { return 1; },
    navigate: (route, params) => {
      state.navigations.push({ route, params: params || {} });
      mock.io.navigations.push({ route, params: params || {} });
      state.route = route; state.params = params || {};
      bump();
    },
    resetTo: (route, params) => store.navigate(route, params),
    goBack: () => { state.navigations.push({ route: 'BACK' }); mock.io.navigations.push({ route: 'BACK' }); bump(); },
    get user() { return state.user; },
    get isOwner() { return state.isOwner; },
    lock: () => {},
    switchToOwner: () => { state.user = { id: 'owner', name: 'Hashmi', role: 'owner' }; state.isOwner = true; bump(); },
    get settings() { return state.settings; },
    reloadSettings: async () => { bump(); },
    setLanguage: async (lang) => { state.lang = lang; bump(); },
    get lang() { return state.lang; },
    get cart() { return state.cart; },
    addToCart: (itemId, qty) => {
      const n = Math.max(1, Number(qty) || 1);
      const line = state.cart.find((l) => l.itemId === itemId);
      if (line) line.qty += n; else state.cart.push({ itemId, qty: n });
      bump();
    },
    setCartQty: (itemId, qty) => {
      const q = Number(qty) || 0;
      state.cart = q <= 0 ? state.cart.filter((l) => l.itemId !== itemId) : state.cart.map((l) => (l.itemId === itemId ? { ...l, qty: q } : l));
      bump();
    },
    setCartRate: (itemId, rate) => { state.cart = state.cart.map((l) => (l.itemId === itemId ? { ...l, rate } : l)); bump(); },
    removeFromCart: (itemId) => { state.cart = state.cart.filter((l) => l.itemId !== itemId); bump(); },
    clearCart: () => { state.cart = []; bump(); },
    get version() { return state.version; },
    bump,
    toast: (msg) => { state.toastMsg = String(msg); state.toastKey += 1; state.toasts.push(String(msg)); mock.io.toasts.push(String(msg)); bump(); },
    get toastMsg() { return state.toastMsg; },
    get toastKey() { return state.toastKey; },
    get scanner() { return state.scanner; },
    openScanner: (req) => { state.scanner = req; mock.io.scannerOpen = req; bump(); },
    closeScanner: () => { state.scanner = null; bump(); },
    get syncStatus() { return state.syncStatus; },
    refreshSyncStatus: async () => { bump(); },
    runSync: async (full) => {
      const report = { pushed: 0, pulled: 0, errors: 0, message: 'mocked sync', full: !!full };
      state.syncReports.push(report);
      state.syncStatus = { ...state.syncStatus, lastSyncAt: Date.now(), pending: 0, message: 'mocked sync' };
      bump();
      return report;
    },
    requestAutoSync: async () => {},
    get catalogueStatus() { return state.catalogueStatus; },
    catalogueRetry: () => { state.catalogueStatus = { stage: 'extracting', progress: 0.5, count: 0, error: '', marker: '' }; bump(); },
    setCatalogueStatus: (st) => { state.catalogueStatus = st; bump(); },
    get catalogueFilters() { return state.catalogueFilters; },
    setCatalogueFilters: (f) => { state.catalogueFilters = f || {}; bump(); },
    clearCatalogueFilters: () => { state.catalogueFilters = {}; bump(); },
    setSyncStatus: (st) => { state.syncStatus = { ...state.syncStatus, ...st }; bump(); },
    signOut: async () => { state.syncStatus = { ...state.syncStatus, signedInEmail: null }; bump(); },
  };
  return store;
}

function freshDb(file) {
  const dbPath = file || path.join(buildDir, 'mock-app.db');
  try { fs.unlinkSync(dbPath); } catch { /* fresh */ }
  try { fs.unlinkSync(`${dbPath}-wal`); } catch { /* fresh */ }
  try { fs.unlinkSync(`${dbPath}-shm`); } catch { /* fresh */ }
  return dbPath;
}

async function boot(opts) {
  const o = opts || {};
  compile();
  // install the module mocks FIRST so the compiled app picks them up
  mock = require('./mocks.cjs');
  mock.install();
  mock.io.reset();
  rt.resetRuntime();

  globalThis.__HASHMI_MOCK_DBS = new Map();
  const dbPath = freshDb(o.dbPath);
  globalThis.__HASHMI_MOCK_DB_DIR = path.dirname(dbPath);
  globalThis.__HASHMI_MOCK_DB_FILE = dbPath;
  const db = require(path.join(root, 'node_modules', 'better-sqlite3'))(dbPath);
  db.close();

  // point the shim at the fresh file: Expo's openDatabaseAsync(name) uses the name
  globalThis.__HASHMI_MOCK_DB_NAME = dbPath;

  const req = (rel) => require(path.join(codeDir, rel));
  const mods = {
    db: req('db.js'),
    catalogue: req('catalogue.js'),
    semantic: req('semantic.js'),
    services: req('services.js'),
    features: req('features.js'),
    business: req('business.js'),
    dbBusiness: req('dbBusiness.js'),
  };

  // The real schema, exactly as the app creates it on first launch.
  await mods.db.initDB();

  // The screens import './store' — give them the fake store.
  const store = buildStore(o);
  const storePath = path.join(codeDir, 'store.js');
  fs.writeFileSync(storePath, `module.exports = { useStore: () => globalThis.__HASHMI_STORE__ };`);
  globalThis.__HASHMI_STORE__ = store;

  // The screens import '../services' — wrap the REAL module and record IO.
  // Keep the compiled implementation under a different name so the wrapper can
  // require it (writing the wrapper over it would destroy the real code).
  const servicesPath = path.join(codeDir, 'services.js');
  const realServicesPath = path.join(codeDir, 'services.impl.js');
  fs.copyFileSync(servicesPath, realServicesPath);   // BEFORE the wrapper is written
  fs.writeFileSync(servicesPath, `
const real = require(${JSON.stringify(realServicesPath)});
const io = globalThis.__HASHMI_IO__;
const wrapped = Object.assign({}, real);
// The pure payload builders stay REAL; only the side-effecting calls are recorded.
for (const fn of ['shareFile', 'openSms', 'openWhatsApp', 'openUpi', 'printHtml', 'printHtmlToPdf', 'writeExportFile', 'persistPhoto', 'pickPhoto', 'pickPhotoWithInfo', 'pickBackupJson', 'pickCsvRows', 'pickDocumentFile', 'searchInternet', 'isOnline', 'fetchImageToFile', 'readTextFile', 'readFileBytes']) {
  wrapped[fn] = async (...args) => {
    io.servicesCalls.push({ fn, args });
    if (fn === 'shareFile') { io.shares.push({ uri: args[0], dialogTitle: args[1] }); return true; }
    if (fn === 'openSms') { io.links.push(real.smsLink(args[0], args[1])); return true; }
    if (fn === 'openWhatsApp') { io.links.push(real.whatsappLink(args[0], args[1])); return true; }
    if (fn === 'openUpi') { io.links.push(real.upiPayLink(args[0], args[1], args[2])); return true; }
    if (fn === 'printHtml') { io.prints.push({ kind: 'print', html: args[0] }); return undefined; }
    if (fn === 'printHtmlToPdf') { io.prints.push({ kind: 'pdf', html: args[0] }); return 'file:///mock/cache/print.pdf'; }
    if (fn === 'writeExportFile') { io.files.set(args[0], args[1]); return 'file:///mock/cache/' + args[0]; }
    if (fn === 'isOnline') return true;
    if (fn === 'pickPhoto' || fn === 'pickPhotoWithInfo' || fn === 'pickBackupJson' || fn === 'pickCsvRows' || fn === 'pickDocumentFile') return io.pickerResult === null ? null : io.pickerResult;
    if (fn === 'qrDataUrl') return 'data:image/png;base64,MOCKQR';
    if (fn === 'searchInternet') return { found: false, candidates: [], reason: 'mocked offline' };
    if (fn === 'fetchImageToFile') return null;
    if (fn === 'readTextFile') return '';
    if (fn === 'readFileBytes') return new Uint8Array();
    if (fn === 'persistPhoto') return args[0];
    return null;
  };
}
module.exports = wrapped;
`);
  mock.io.servicesCalls = [];
  globalThis.__HASHMI_IO__ = mock.io;

  // Fake timers make the app's debounces/timeouts resolve inside settle().
  global.setTimeout = rt.fake.setTimeout;
  global.clearTimeout = rt.fake.clearTimeout;
  global.setInterval = rt.fake.setInterval;
  global.clearInterval = rt.fake.clearInterval;

  booted = true;
  return { store, mods, dbPath, io: mock.io, rt };
}

/** Render a screen component by name from src/screens. */
async function render(screenName, props) {
  const store = globalThis.__HASHMI_STORE__;
  // "CatalogueBrowsePanel:VehicleBrowser" → file + named export, so panels that
  // are not routes can be swept button-by-button too.
  const [filePart, exportPart] = String(screenName).split(':');
  const mod = require(path.join(codeDir, 'screens', `${filePart}.js`));
  const exported = exportPart
    ? (typeof mod[exportPart] === 'function' ? exportPart : '')
    : (Object.keys(mod).find((k) => /Screen$/.test(k) && typeof mod[k] === 'function') || Object.keys(mod).find((k) => typeof mod[k] === 'function'));
  if (!exported) throw new Error(`no component export in ${screenName}`);
  const Comp = mod[exported];
  const state = { tree: [], errors: [] };
  const safeProps = Object.assign({}, props || {});
  safeProps.params = Object.assign({}, safeProps.params || {});
  screenSeq += 1;
  const instance = {
    screenName,
    Comp,
    props: safeProps,
    store,
    // Each mounted screen owns its own hook namespace: two screens alive at once
    // (a detail rendered while a list is still around) must not share state.
    rootPath: `root${screenSeq}`,
    out: [],
    pressLog: [],
    textLog: [],
    render() {
      // NOTE: hooks are positional per component path, so a re-render must NOT
      // reset the instance store — only a fresh mount (new render() call on a new
      // screen object) does that, in H.render().
      const before = rt.errors.length;
      rt.beginRender();
      this.out = [];
      rt.bumpRender();
      rt.renderTree(rt.el(this.Comp, this.props), this.rootPath, this.out);
      rt.commitEffects();
      if (rt.errors.length > before) {
        rt.cumulativeErrors = (rt.cumulativeErrors || []).concat(rt.errors.slice(before));
      }
      this.errors = rt.errors.slice();
      return this;
    },
    /** re-render while state changes or effects queue work */
    async settle(rounds = 30) {
      for (let i = 0; i < rounds; i++) {
        await rt.drain(3);
        if (!rt.isDirty()) {
          rt.commitEffects();
          await rt.drain(1);
          if (!rt.isDirty()) break;
        }
        this.render();
      }
      this.errors = rt.errors.slice();
      return this;
    },
    allNodes() {
      const flat = [];
      const walk = (nodes) => {
        for (const n of nodes || []) {
          flat.push(n);
          if (n.kind === 'host' && n.children) walk(n.children);
        }
      };
      walk(this.out);
      return flat;
    },
    /** every interactive host node, with its visible text */
    controls() {
      const interesting = new Set(['Pressable', 'TouchableOpacity', 'TouchableHighlight', 'Button', 'Switch', 'TextInput']);
      return this.allNodes()
        .filter((n) => n.kind === 'host' && interesting.has(n.type))
        .map((n) => ({ node: n, text: textOf(n), label: n.props.accessibilityLabel || n.props['aria-label'] || '', testID: n.props.testID || '' }));
    },
    text() {
      return this.allNodes().filter((n) => n.kind === 'text').map((n) => n.text).join(' ');
    },
    /** nearest ancestor (or self) that actually has an onPress */
    pressableFor(node) {
      let cur = node;
      let hops = 0;
      while (cur && hops < 8) {
        if (cur.props && typeof cur.props.onPress === 'function') return cur;
        cur = cur.parent;
        hops += 1;
      }
      return null;
    },
    press(matcher, opts) {
      const list = this.controls();
      const m = typeof matcher === 'function' ? matcher : (c) => new RegExp(matcher, 'i').test(`${c.text} ${c.label} ${c.testID}`);
      const hit = opts && opts.nth ? list.filter(m)[opts.nth] : list.find(m);
      if (!hit) return { pressed: false, reason: `no control matched ${matcher}` };
      // A Chip/row may put its text inside nested views; climb to the real
      // pressable instead of silently doing nothing.
      const target = this.pressableFor(hit.node);
      if (!target) return { pressed: false, reason: 'control has no onPress' };
      const onPress = target.props.onPress;
      this.pressLog.push({ text: hit.text, label: hit.label });
      try { onPress({ preventDefault() {}, nativeEvent: {} }); return { pressed: true, text: hit.text, label: hit.label }; }
      catch (e) { this.errors.push({ path: 'onPress', name: hit.text, error: e }); return { pressed: false, reason: e.message, threw: e }; }
    },
    /** nearest ancestor (or self) that actually has an onLongPress */
    longPressableFor(node) {
      let cur = node;
      let hops = 0;
      while (cur && hops < 8) {
        if (cur.props && typeof cur.props.onLongPress === 'function') return cur;
        cur = cur.parent;
        hops += 1;
      }
      return null;
    },
    /** v1.2.8 (item G): fire a long-press exactly like the OS would. */
    longPress(matcher) {
      const list = this.controls();
      const m = typeof matcher === 'function' ? matcher : (c) => new RegExp(matcher, 'i').test(`${c.text} ${c.label} ${c.testID}`);
      const hit = list.find(m);
      if (!hit) return { pressed: false, reason: `no control matched ${matcher}` };
      const target = this.longPressableFor(hit.node);
      if (!target) return { pressed: false, reason: 'control has no onLongPress' };
      this.pressLog.push({ text: hit.text, label: hit.label, long: true });
      try {
        target.props.onLongPress({ preventDefault() {}, nativeEvent: {} });
        return { pressed: true, text: hit.text, label: hit.label };
      } catch (e) { this.errors.push({ path: 'onLongPress', name: hit.text, error: e }); return { pressed: false, reason: e.message, threw: e }; }
    },
    pressNode(node) {
      const target = this.pressableFor(node);
      if (!target) return { pressed: false, reason: 'no pressable ancestor' };
      this.pressLog.push({ text: textOf(target), label: target.props.accessibilityLabel || '' });
      try { target.props.onPress({ preventDefault() {}, nativeEvent: {} }); return { pressed: true }; }
      catch (e) { this.errors.push({ path: 'onPress', error: e }); return { pressed: false, reason: e.message }; }
    },
    type(matcher, value) {
      const list = this.controls().filter((c) => c.node.type === 'TextInput');
      const m = typeof matcher === 'function' ? matcher : (c) => new RegExp(matcher, 'i').test(`${c.label} ${c.testID} ${textOf(c.node)}`);
      const hit = list.find(m);
      if (!hit) return { typed: false, reason: 'no input matched' };
      const fn = hit.node.props.onChangeText;
      if (typeof fn !== 'function') return { typed: false, reason: 'no onChangeText' };
      this.textLog.push({ label: hit.label, value });
      try { fn(value); return { typed: true }; } catch (e) { this.errors.push({ path: 'onChangeText', error: e }); return { typed: false, reason: e.message }; }
    },
    find(matcher) { return this.allNodes().find((n) => n.kind === 'host' && new RegExp(matcher, 'i').test(`${n.type} ${n.props.accessibilityLabel || ''} ${textOf(n)}`)); },
  };
  rt.clearErrors();    // per-screen error list: no bleed between screens
  rt.resetRuntime();   // fresh mount for this screen object
  instance.render();
  await instance.settle();
  return instance;
}

function textOf(node) {
  const parts = [];
  const walk = (n) => {
    for (const c of n.children || []) {
      if (c.kind === 'text') parts.push(c.text);
      else walk(c);
    }
  };
  walk(node);
  return parts.join(' ').replace(/\s+/g, ' ').trim();
}

module.exports = { boot, render, buildStore, freshDb, textOf, rt, get io() { return mock.io; }, get supa() { return mock.supaState; }, root, buildDir, codeDir };
