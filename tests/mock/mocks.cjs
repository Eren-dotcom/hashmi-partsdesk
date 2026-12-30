// ── module mocks for the v1.2.7 A–Z mock run ────────────────────────────────
// Everything the app imports from a bare package name is intercepted here and
// replaced with a deterministic, recording fake. The app's OWN code (screens,
// db.ts, catalogue.ts, pure modules) runs for real — that is the point.
//
// Recorded side effects (shares, WhatsApp/SMS/UPI intents, printing, file
// writes, permission prompts) are captured in `io` so tests can assert the
// EXACT payloads. Nothing here performs a network request, opens another app,
// touches a printer, or uses a real credential.

const path = require('path');
const Module = require('module');
const rt = require('./runtime.cjs');

const io = {
  navigations: [],      // store.navigate calls
  toasts: [],
  alerts: [],
  links: [],            // Linking.openURL / expo-sharing / sms / whatsapp / upi
  shares: [],
  clipboard: [],        // v1.2.8 (item G): expo-clipboard setStringAsync values
  prints: [],
  files: new Map(),     // path -> content (fake filesystem)
  permissions: {},      // name -> 'granted' | 'denied' | 'blocked'
  pickerResult: null,   // what a photo/doc picker returns next
  cameraPermission: 'granted',
  mlkitLinked: true,
  fetches: [],
  fetchResponses: [],   // canned {status, body, headers} queue for the online steps
  reset() {
    this.navigations = []; this.toasts = []; this.alerts = []; this.links = [];
    this.shares = []; this.prints = []; this.files = new Map(); this.clipboard = []; this.clipboardFails = false;
    this.permissions = {}; this.pickerResult = null; this.cameraPermission = 'granted';
    this.fetches = []; this.fetchResponses = []; this.servicesCalls = []; this.mlkitLinked = true;
  },
};

// ── react ───────────────────────────────────────────────────────────────────
const react = {
  useState: rt.useState,
  useRef: rt.useRef,
  useMemo: rt.useMemo,
  useCallback: rt.useCallback,
  useEffect: rt.useEffect,
  useReducer: rt.useReducer,
  useContext: rt.useContext,
  createContext: rt.createContext,
  memo: rt.memo,
  forwardRef: rt.forwardRef,
  Fragment: rt.Fragment,
  createElement: (type, props, ...kids) => rt.el(type, { ...(props || {}), children: kids.length ? (kids.length === 1 ? kids[0] : kids) : (props || {}).children }),
  cloneElement: (e, props) => rt.el(e.type, { ...(e.props || {}), ...(props || {}) }),
  Children: {
    toArray: (c) => (Array.isArray(c) ? c.flat(6) : c == null ? [] : [c]),
    map: (c, fn) => (Array.isArray(c) ? c.flat(6) : c == null ? [] : [c]).map(fn),
    count: (c) => (Array.isArray(c) ? c.flat(6).length : c == null ? 0 : 1),
    only: (c) => c,
  },
  isValidElement: (e) => rt.isElement(e),
  Component: class Component {
    constructor(props) { this.props = props || {}; this.state = {}; this.context = null; }
    setState(updater, cb) {
      const next = typeof updater === 'function' ? updater(this.state, this.props) : updater;
      this.state = { ...this.state, ...(next || {}) };
      rt.setDirty();
      if (typeof cb === 'function') cb();
    }
    componentDidMount() {}
    componentWillUnmount() {}
    render() { return null; }
    forceUpdate(cb) { rt.setDirty(); if (typeof cb === 'function') cb(); }
  },
  PureComponent: null, // filled in below (class expression cannot extend `this` here)
  createRef: () => ({ current: null }),
  useLayoutEffect: rt.useEffect,
  useId: () => `id-${Math.random().toString(36).slice(2)}`,
  StrictMode: ({ children }) => children,
  version: '19.3.0-mock',
};
react.PureComponent = class PureComponent extends react.Component {};

const jsxRuntime = {
  jsx: (type, props, key) => rt.el(type, props, key),
  jsxs: (type, props, key) => rt.el(type, props, key),
  jsxDEV: (type, props, key) => rt.el(type, props, key),
  Fragment: rt.Fragment,
};

// ── react-native ────────────────────────────────────────────────────────────
const HOST = (name) => name; // host components are plain strings for the mock renderer
const hostNames = [
  'View', 'Text', 'Pressable', 'TouchableOpacity', 'TouchableHighlight', 'TextInput', 'ScrollView',
  'FlatList', 'SectionList', 'Image', 'ImageBackground', 'Modal', 'ActivityIndicator', 'Switch',
  'RefreshControl', 'KeyboardAvoidingView', 'SafeAreaView', 'StatusBar', 'Button', 'VirtualizedList',
  'Animated.View', 'Animated.Text', 'Animated.ScrollView',
];
const components = {};
for (const n of hostNames) components[n] = HOST(n);
// Modal renders its children only when visible — like the real thing, so a
// viewer that is never mounted shows up as missing text in the mock run.
components.Modal = function Modal(props) {
  if (!props || props.visible === false) return null;
  // Emit a real host node so the tree shows the modal boundary (tests can tell
  // "inside the viewer" from "the page behind it").
  return rt.el('Modal', { ...props }, props.children);
};

const styleSheet = {
  create: (s) => s,
  flatten: (s) => (Array.isArray(s) ? Object.assign({}, ...s.filter(Boolean)) : (s || {})),
  absoluteFill: { position: 'absolute', left: 0, right: 0, top: 0, bottom: 0 },
  absoluteFillObject: { position: 'absolute', left: 0, right: 0, top: 0, bottom: 0 },
  hairlineWidth: 1,
  compose: (a, b) => [a, b],
};

let dimensions = { width: 400, height: 800, scale: 2, fontScale: 1 };
const listeners = [];
const rn = {
  ...components,
  StyleSheet: styleSheet,
  Dimensions: {
    get: () => dimensions,
    addEventListener: (t, fn) => { listeners.push(fn); return { remove() {} }; },
    set: (d) => { dimensions = { ...dimensions, ...d }; },
  },
  useWindowDimensions: () => dimensions,
  PixelRatio: { get: () => 2, getFontScale: () => 1, roundToNearestPixel: (n) => Math.round(n) },
  Platform: { OS: 'android', Version: 34, select: (o) => (o.android !== undefined ? o.android : o.default), constants: {} },
  Alert: {
    alert: (title, message) => { io.alerts.push({ title, message }); },
  },
  Linking: {
    openURL: async (url) => { io.links.push(url); return true; },
    canOpenURL: async () => true,
    getInitialURL: async () => null,
    addEventListener: () => ({ remove() {} }),
  },
  Share: { share: async (payload) => { io.shares.push(payload); return { action: 'sharedAction' }; } },
  Keyboard: { dismiss: () => {}, addListener: () => ({ remove() {} }) },
  InteractionManager: { runAfterInteractions: (fn) => { if (typeof fn === 'function') fn(); return { cancel() {} }; } },
  AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) },
  BackHandler: { addEventListener: () => ({ remove() {} }), removeEventListener: () => {} },
  Animated: {
    Value: class { constructor(v) { this.v = v; } setValue(v) { this.v = v; } interpolate() { return this; } },
    timing: () => ({ start: (cb) => { if (cb) cb({ finished: true }); }, stop() {} }),
    spring: () => ({ start: (cb) => { if (cb) cb({ finished: true }); }, stop() {} }),
    sequence: () => ({ start: (cb) => { if (cb) cb({ finished: true }); }, stop() {} }),
    loop: () => ({ start: (cb) => { if (cb) cb({ finished: true }); }, stop() {} }),
    parallel: (anims) => ({ start: (cb) => { (Array.isArray(anims) ? anims : []).forEach((a) => a && a.start && a.start()); if (cb) cb({ finished: true }); }, stop() {} }),
    stagger: (_t, anims) => ({ start: (cb) => { (Array.isArray(anims) ? anims : []).forEach((a) => a && a.start && a.start()); if (cb) cb({ finished: true }); }, stop() {} }),
    delay: () => ({ start: (cb) => { if (cb) cb({ finished: true }); }, stop() {} }),
    decay: () => ({ start: (cb) => { if (cb) cb({ finished: true }); }, stop() {} }),
    event: () => {},
    createAnimatedComponent: (C) => C,
    add: () => ({ start: (cb) => { if (cb) cb({ finished: true }); }, stop() {} }),
    multiply: () => ({ start: (cb) => { if (cb) cb({ finished: true }); }, stop() {} }),
    divide: () => ({ start: (cb) => { if (cb) cb({ finished: true }); }, stop() {} }),
    modulo: () => ({ start: (cb) => { if (cb) cb({ finished: true }); }, stop() {} }),
    diffClamp: () => ({ start: (cb) => { if (cb) cb({ finished: true }); }, stop() {} }),
    View: HOST('Animated.View'),
    Text: HOST('Animated.Text'),
    ScrollView: HOST('Animated.ScrollView'),
  },
  Easing: { linear: (t) => t, ease: (t) => t, inOut: (f) => f, bezier: () => (t) => t },
  Vibration: { vibrate: () => {} },
  // A dev/production build has ML Kit linked. Tests flip `io.mlkitLinked` to
  // simulate Expo Go (no native module) and prove the honest fallback wording.
  AccessibilityInfo: {
    isReduceMotionEnabled: async () => false,
    isScreenReaderEnabled: async () => false,
    isBoldTextEnabled: async () => false,
    addEventListener: () => ({ remove() {} }),
    removeEventListener: () => {},
    announceForAccessibility: () => {},
    setAccessibilityFocus: () => {},
  },
  PixelRatio: { get: () => 2, getFontScale: () => 1, getPixelSizeForLayoutSize: (n) => Math.round(n * 2), roundToNearestPixel: (n) => Math.round(n) },
  NativeModules: new Proxy({}, {
    get(target, prop) {
      if (prop === 'TextRecognition') return io.mlkitLinked === false ? undefined : { recognize: mlkitRecognize };
      if (typeof prop === 'symbol') return undefined;
      return target[prop];
    },
  }),
  TurboModuleRegistry: { get: () => null, getEnforcing: () => null },
  requireNativeComponent: () => HOST('NativeComponent'),
  findNodeHandle: () => 1,
  UIManager: { measure: () => {}, setLayoutAnimationEnabledExperimental: () => {} },
  LayoutAnimation: { configureNext: () => {}, Presets: { easeInEaseOut: {} } },
};

// ── safe-area, svg, fonts, netinfo, status bar, splash ─────────────────────
const insets = { top: 24, bottom: 12, left: 0, right: 0 };
const safeArea = {
  useSafeAreaInsets: () => insets,
  SafeAreaProvider: ({ children }) => children,
  SafeAreaView: HOST('SafeAreaView'),
  initialWindowMetrics: { insets, frame: dimensions },
  useSafeAreaFrame: () => ({ width: dimensions.width, height: dimensions.height }),
};
const svgNames = ['Svg', 'Circle', 'Rect', 'Path', 'G', 'Line', 'Text', 'TSpan', 'Defs', 'LinearGradient', 'RadialGradient',
  'Stop', 'Polygon', 'Polyline', 'Ellipse', 'Mask', 'ClipPath', 'Use', 'Image', 'Pattern', 'Symbol', 'Marker', 'ForeignObject'];
const svg = { __esModule: true, default: HOST('Svg') };
for (const n of svgNames) svg[n] = HOST(`Svg.${n}`);
// Font packages export weight-named objects; a Proxy is fine as long as it can
// never look like a promise (no `then`) or a symbol.
const fontProxy = new Proxy({ __esModule: true }, {
  get: (t, k) => {
    if (k === 'then' || typeof k === 'symbol' || k === 'toJSON' || k === '__esModule') return undefined;
    if (k === 'default') return { __esModule: true };
    return 1;
  },
});
const fontStub = fontProxy;

const netinfo = {
  fetch: async () => ({ isConnected: true, isInternetReachable: true, type: 'wifi' }),
  addEventListener: () => () => {},
  useNetInfo: () => ({ isConnected: true, isInternetReachable: true, type: 'wifi' }),
};
const statusBar = { setStatusBarStyle: () => {}, setStatusBarBackgroundColor: () => {} };
const splash = { preventAutoHideAsync: async () => {}, hideAsync: async () => {} };
const haptics = { impactAsync: async () => {}, notificationAsync: async () => {}, selectionAsync: async () => {}, ImpactFeedbackStyle: { Light: 'light', Medium: 'medium' }, NotificationFeedbackType: { Success: 'success' } };

// ── expo-file-system (in-memory) ────────────────────────────────────────────
class FakeFile {
  constructor(...parts) {
    const p = parts.map((x) => (typeof x === 'string' ? x : x && x.uri ? x.uri : '')).join('/').replace(/\/+/g, '/');
    this.uri = p.startsWith('/') ? `file://${p}` : p;
    this.name = path.basename(p);
  }
  get exists() { return io.files.has(this.uri); }
  get size() { const c = io.files.get(this.uri); return c === undefined ? 0 : Buffer.byteLength(String(c)); }
  create() { if (!io.files.has(this.uri)) io.files.set(this.uri, ''); }
  write(content) { io.files.set(this.uri, String(content)); }
  textSync() { return String(io.files.get(this.uri) || ''); }
  async text() { return String(io.files.get(this.uri) || ''); }
  async write(content) { io.files.set(this.uri, String(content)); }
  async createAsync() { this.create(); }
  delete() { io.files.delete(this.uri); }
  async bytes() { return new Uint8Array(Buffer.from(String(io.files.get(this.uri) || ''))); }
}
class FakeDirectory {
  constructor(...parts) { this.uri = parts.map((x) => (typeof x === 'string' ? x : x && x.uri ? x.uri : '')).join('/').replace(/\/+/g, '/'); }
  get exists() { return true; }
  create() {}
}
const fileSystem = {
  File: FakeFile,
  Directory: FakeDirectory,
  Paths: { cache: '/mock/cache', document: '/mock/docs', join: (...a) => a.join('/') },
  documentDirectory: 'file:///mock/docs/',
  cacheDirectory: 'file:///mock/cache/',
  getInfoAsync: async (uri) => ({ exists: io.files.has(uri), size: (io.files.get(uri) || '').length, uri }),
  readAsStringAsync: async (uri) => String(io.files.get(uri) || ''),
  writeAsStringAsync: async (uri, content) => { io.files.set(uri, String(content)); },
  makeDirectoryAsync: async () => {},
  copyAsync: async ({ from, to }) => { io.files.set(to, io.files.get(from) || ''); },
  deleteAsync: async (uri) => { io.files.delete(uri); },
  EncodingType: { UTF8: 'utf8', Base64: 'base64' },
};

// ── images / camera / pickers / sharing / print / ocr ───────────────────────
const imageManipulator = {
  ImageManipulator: { manipulate: (uri) => ({ resize: () => ({ renderAsync: async () => ({ saveAsync: async () => ({ uri }) }) }), renderAsync: async () => ({ saveAsync: async () => ({ uri }) }) }) },
  manipulateAsync: async (uri) => ({ uri, width: 800, height: 600 }),
  SaveFormat: { JPEG: 'jpeg', PNG: 'png' },
};
const imagePicker = {
  launchCameraAsync: async () => (io.pickerResult ? { canceled: false, assets: [{ uri: io.pickerResult, width: 800, height: 600 }] } : { canceled: true, assets: null }),
  launchImageLibraryAsync: async () => (io.pickerResult ? { canceled: false, assets: [{ uri: io.pickerResult, width: 800, height: 600 }] } : { canceled: true, assets: null }),
  requestCameraPermissionsAsync: async () => ({ granted: io.cameraPermission !== 'denied', status: io.cameraPermission }),
  requestMediaLibraryPermissionsAsync: async () => ({ granted: io.cameraPermission !== 'denied', status: io.cameraPermission }),
  MediaTypeOptions: { Images: 'Images' },
  MediaType: { images: 'images' },
};
const documentPicker = {
  getDocumentAsync: async () => (io.pickerResult ? { canceled: false, assets: [{ uri: io.pickerResult, name: path.basename(io.pickerResult), size: 120 }] } : { canceled: true, assets: null }),
};
const sharing = {
  isAvailableAsync: async () => true,
  shareAsync: async (uri, opts) => { io.shares.push({ uri, ...(opts || {}) }); },
};
const print = {
  printAsync: async (opts) => { io.prints.push({ kind: 'print', ...opts }); },
  printToFileAsync: async (opts) => { io.prints.push({ kind: 'pdf', ...opts }); return { uri: 'file:///mock/cache/print.pdf' }; },
};
const camera = {
  CameraView: HOST('CameraView'),
  useCameraPermissions: () => [{ granted: io.cameraPermission === 'granted', canAskAgain: io.cameraPermission !== 'blocked', status: io.cameraPermission }, async () => ({ granted: io.cameraPermission === 'granted' })],
  Camera: { Constants: {}, Type: {} },
};
const constants = { expoConfig: { version: '1.2.7', extra: {} }, nativeAppVersion: '1.2.7', platform: { android: {} } };
const splashMod = splash;

// ML Kit OCR — mocked native module surface used by src/mlkit.ts
const mlkitRecognize = async () => ({ text: globalThis.__mockOcrText || '', blocks: [] });
const mlkit = {
  // The real package's JS entry exposes both shapes depending on version.
  default: { recognize: mlkitRecognize },
  TextRecognition: { recognize: mlkitRecognize },
  recognize: mlkitRecognize,
};

// ── supabase (no network, no credentials) ───────────────────────────────────
const supaState = { signedIn: null, mode: 'ok', calls: [] };
function makeSupabaseClient() {
  const result = (table) => {
    supaState.calls.push({ table });
    if (supaState.mode === 'offline') return { data: null, error: { message: 'Network request failed' } };
    if (supaState.mode === 'rls') return { data: null, error: { message: 'new row violates row-level security policy' } };
    return { data: [], error: null };
  };
  const builder = (table) => {
    const b = {
      select: () => b, insert: () => b, update: () => b, upsert: () => b, delete: () => b,
      eq: () => b, neq: () => b, in: () => b, order: () => b, limit: () => b, range: () => b,
      single: async () => result(table), maybeSingle: async () => result(table),
      then: (res) => Promise.resolve(result(table)).then(res),
    };
    return b;
  };
  return {
    from: (t) => builder(t),
    auth: {
      getSession: async () => ({ data: { session: supaState.signedIn }, error: null }),
      getUser: async () => ({ data: { user: supaState.signedIn ? { id: 'user-1', email: supaState.signedIn } : null }, error: null }),
      signInWithPassword: async ({ email }) => {
        if (supaState.mode === 'offline') return { data: null, error: { message: 'Network request failed' } };
        if (supaState.mode === 'badpass') return { data: null, error: { message: 'Invalid login credentials' } };
        supaState.signedIn = email; return { data: { user: { id: 'user-1', email }, session: { access_token: 'mock-token' } }, error: null };
      },
      signUp: async ({ email }) => { supaState.signedIn = email; return { data: { user: { id: 'user-1', email }, session: null }, error: null }; },
      signOut: async () => { supaState.signedIn = null; return { error: null }; },
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
      resetPasswordForEmail: async () => ({ error: null }),
    },
    rpc: async (fn) => { supaState.calls.push({ rpc: fn }); return supaState.mode === 'offline' ? { data: null, error: { message: 'Network request failed' } } : { data: [], error: null }; },
    channel: () => ({ on: () => ({ subscribe: () => ({}) }) }),
    removeChannel: () => {},
    storage: { from: () => ({ upload: async () => ({ error: null }), getPublicUrl: () => ({ data: { publicUrl: 'https://mock.example/x.png' } }) }) },
  };
}

// ── install ─────────────────────────────────────────────────────────────────
const originalLoad = Module._load;
const MOCKS = {
  react: react,
  'react/jsx-runtime': jsxRuntime,
  'react/jsx-dev-runtime': jsxRuntime,
  'react-native': rn,
  'react-native-safe-area-context': safeArea,
  'react-native-svg': svg,
  '@expo-google-fonts/inter': fontStub,
  '@expo-google-fonts/plus-jakarta-sans': fontStub,
  '@expo-google-fonts/poppins': fontStub,
  '@react-native-community/netinfo': netinfo,
  '@react-native-ml-kit/text-recognition': mlkit,
  '@supabase/supabase-js': { createClient: () => makeSupabaseClient() },
  'expo': { ...splash, ...constants, ...fileSystem },
  'expo-file-system': fileSystem,
  'expo-constants': constants,
  'expo-camera': camera,
  'expo-image-manipulator': imageManipulator,
  'expo-image-picker': imagePicker,
  'expo-document-picker': documentPicker,
  'expo-sharing': sharing,
  'expo-print': print,
  'expo-status-bar': { StatusBar: HOST('StatusBar'), setStatusBarStyle: statusBar.setStatusBarStyle },
  'expo-splash-screen': splash,
  'expo-haptics': haptics,
  // v1.2.8 (item G): tap-to-copy. Records every copied value so a test can
  // assert the EXACT string that reached the clipboard. `io.clipboardFails`
  // simulates a device where the copy refuses (the app must say so honestly).
  'expo-clipboard': {
    setStringAsync: async (value) => {
      if (io.clipboardFails) throw new Error('clipboard unavailable');
      io.clipboard.push(String(value));
      return true;
    },
    getStringAsync: async () => io.clipboard[io.clipboard.length - 1] || '',
  },
  'expo-font': { loadAsync: async () => {}, isLoaded: () => true, useFonts: () => [true, null] },
  'expo-secure-store': {
    getItemAsync: async (k) => io.files.get(`secure:${k}`) || null,
    setItemAsync: async (k, v) => { io.files.set(`secure:${k}`, v); },
    deleteItemAsync: async (k) => { io.files.delete(`secure:${k}`); },
    isAvailableAsync: async () => true,
  },
  'expo-dev-client': { update: {} },
  'onnxruntime-react-native': { InferenceSession: { create: async () => ({ run: async () => ({}) }) }, Tensor: class {} },
  'react-native-url-polyfill/auto': {},
  'expo-asset': { Asset: { fromModule: (m) => ({ downloadAsync: async () => {}, localUri: 'file:///mock/asset', uri: 'file:///mock/asset', name: 'asset' }) }, useAssets: () => [[], null] },
  'expo-modules-core': { requireNativeModule: (n) => ({ name: n }), requireOptionalNativeModule: () => null },
};

const ASSET_RE = /\.(png|jpe?g|gif|webp|bmp|svg|ttf|otf|woff2?|onnx|db|db\.gz|gz|mp3|wav)$/i;

let realFetch = null;

function install() {
  // NO REAL NETWORK: every outbound fetch is recorded and fails as offline, so
  // a mocked run can never reach a live service (and undici never starts a
  // socket under the fake timers). This is the honest "no network in mock".
  if (!realFetch) realFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    io.fetches.push({ url: String(url), method: (opts && opts.method) || 'GET' });
    // v1.2.8 (item F): a test may enqueue canned responses so the barcode/QR
    // waterfall can be driven through hit / miss / rate-limit without ever
    // touching the network. Anything not enqueued still fails as offline.
    if (io.fetchResponses.length) {
      const next = io.fetchResponses.shift();
      const status = next.status === undefined ? 200 : next.status;
      const body = next.body === undefined ? '' : next.body;
      return {
        ok: status >= 200 && status < 300, status, statusText: next.statusText || `mock ${status}`,
        headers: { get: (k) => (next.headers ? next.headers[k] || next.headers[String(k).toLowerCase()] || null : null) },
        json: async () => { try { return JSON.parse(body); } catch { return {}; } },
        text: async () => body,
        arrayBuffer: async () => new ArrayBuffer(0),
      };
    }
    return {
      ok: false, status: 0, statusText: 'offline (mock harness)',
      headers: { get: () => null },
      json: async () => ({}), text: async () => '', arrayBuffer: async () => new ArrayBuffer(0),
    };
  };
  Module._load = function patched(request, parent, isMain) {
    if (Object.prototype.hasOwnProperty.call(MOCKS, request)) return MOCKS[request];
    if (request === 'react-native/Libraries/Linking/Linking') return rn.Linking;
    // Bundled assets: RN gives back an asset id; the mock gives a stable number.
    if (ASSET_RE.test(request)) return 1;
    return originalLoad.apply(this, arguments);
  };
}
function uninstall() { Module._load = originalLoad; if (realFetch) globalThis.fetch = realFetch; }

module.exports = { install, uninstall, io, MOCKS, supaState, dimensions, setDimensions: (d) => { dimensions = { ...dimensions, ...d }; }, makeSupabaseClient, rn };
