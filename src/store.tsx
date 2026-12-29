// ── App store ──────────────────────────────────────────────────────────────────
// Navigation stack, PIN session (owner/staff), settings + language, cart,
// scanner requests, toast, and sync status. SQLite (db.ts) remains the data
// layer — this store only holds session/UI state.

import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import NetInfo from '@react-native-community/netinfo';
import { AppState } from 'react-native';
// SecureStore is no longer used here (PIN unlock removed — see Session note).
import {
  getCart,
  getSetting,
  getShopSettings,
  initDB,
  saveCart,
  saveShopSettings,
  setSetting,
} from './db';
import { getSyncSnapshot, syncNow, type SyncReport, type SyncStateName } from './sync';
import type { CartLine, ShopSettings } from './types';
import { tr, type Lang } from './i18n';
import { round2 as round2Safe } from './format';
import type { CatalogueStatus } from './catalogue';
import type { CatalogueFilters } from './semantic';
import { bootProgressForStage, type BootStage } from './boot';
import { shouldAutoSync } from './supabaseSetup';

export type RouteName =
  | 'Home' | 'Inventory' | 'Billing' | 'More'
  | 'ItemDetail' | 'AddPart' | 'Invoices' | 'InvoiceView'
  | 'LowStock' | 'Khata' | 'Suppliers' | 'SupplierOcr'
  | 'Returns' | 'Locations' | 'Transfer' | 'Labels'
  | 'Earnings' | 'Staff' | 'Settings' | 'Movements' | 'BulkScan' | 'CodeLookup'
  | 'LinkImport' | 'Catalog' | 'BulkImport'
  | 'Catalogue' | 'CatalogueDetail'
  | 'PhotoSearch' | 'Garage' | 'DailyClosing' | 'DeadStock' | 'Business'
  | 'SupabaseSetup';

export interface Route {
  name: RouteName;
  params: Record<string, any>;
}

export interface SessionUser {
  id: string;
  name: string;
  role: 'owner' | 'staff';
}

export interface BulkEntry {
  code: string;
  qty: number;
  direction: 'IN' | 'OUT';
}

export interface ScannerRequest {
  title: string;
  mode: 'single' | 'bulk';
  defaultDirection: 'IN' | 'OUT';
  onCode: (code: string, qty: number, direction: 'IN' | 'OUT') => void | Promise<void>;
  onBulkConfirm?: (entries: BulkEntry[]) => void | Promise<void>;
}

export interface SyncUiStatus {
  state: SyncStateName | 'pending' | 'syncing';
  pending: number;
  lastSyncAt: number;
  message: string;
  /** Honest backend-card fields (from getSyncSnapshot). */
  configured?: boolean;
  signedInEmail?: string | null;
  stuck?: number;
  lastError?: string;
}

interface StoreValue {
  ready: boolean;
  /** Real startup progress for the loading screen (stage + 0..1 + error). */
  bootStage: BootStage;
  bootProgress: number;
  bootError: string | null;
  retryBoot: () => void;
  continueAfterBootError: () => void;
  onboardingSeen: boolean | null;
  completeOnboarding: () => Promise<void>;
  route: Route;
  navDepth: number;
  navigate: (name: RouteName, params?: Record<string, any>) => void;
  goBack: () => void;
  resetTo: (name: RouteName, params?: Record<string, any>) => void;
  user: SessionUser | null;
  isOwner: boolean;
  // No PIN unlock exists (v1.1.3+): owner/staff is a role switch, not a lock screen.
  lock: () => void;
  switchToOwner: () => void;
  settings: ShopSettings | null;
  reloadSettings: () => Promise<void>;
  setLanguage: (lang: Lang) => Promise<void>;
  lang: Lang;
  t: (key: string) => string;
  cart: CartLine[];
  addToCart: (itemId: string, qty?: number) => void;
  setCartQty: (itemId: string, qty: number) => void;
  setCartRate: (itemId: string, rate: number | undefined) => void;
  removeFromCart: (itemId: string) => void;
  clearCart: () => void;
  version: number;
  bump: () => void;
  toast: (msg: string) => void;
  toastMsg: string | null;
  toastKey: number;
  scanner: ScannerRequest | null;
  openScanner: (req: ScannerRequest) => void;
  closeScanner: () => void;
  syncStatus: SyncUiStatus;
  catalogueStatus: CatalogueStatus;
  catalogueRetry: () => void;
  /** Shared catalogue filters (Year/Type/Model/Part brand/Vehicle brand) —
   *  one state for Catalogue, Inventory catalogue hits and the scanner. */
  catalogueFilters: CatalogueFilters;
  setCatalogueFilters: (f: CatalogueFilters) => void;
  clearCatalogueFilters: () => void;
  refreshSyncStatus: () => Promise<void>;
  runSync: (fullBackup?: boolean, force?: boolean) => Promise<SyncReport | undefined>;
  /** v1.2.5: debounced automatic sync (open / reconnect / after sign-in / key change). */
  requestAutoSync: (reason: string) => Promise<void>;
  /** Plain-English label for the whole cloud state (built in supabaseSetup.ts). */
}

const Ctx = createContext<StoreValue | null>(null);

export function useStore(): StoreValue {
  const v = useContext(Ctx);
  if (!v) throw new Error('useStore outside provider');
  return v;
}

const TAB_ROOTS: RouteName[] = ['Home', 'Inventory', 'Billing', 'More'];
// The old owner-PIN SecureStore keys (hashmi_owner_salt / hashmi_owner_pin_hash)
// are intentionally no longer read or written. Any values stored by older
// versions are left exactly as they are — only the dead gate code is gone.

export function HashmiProvider({ children }: { children: React.ReactNode }) {
  const [ready, setReady] = useState(false);
  const [bootStage, setBootStage] = useState<BootStage>('starting');
  const [bootError, setBootError] = useState<string | null>(null);
  const [bootAttempt, setBootAttempt] = useState(0);
  const retryBoot = useCallback(() => {
    setBootError(null);
    setBootStage('starting');
    setBootAttempt((a) => a + 1);
  }, []);
  const continueAfterBootError = useCallback(() => {
    // Explicit user choice after a failed boot: open with safe defaults
    // (per-action errors will surface honestly) instead of trapping them.
    setBootError(null);
    setBootStage('ready');
    setOnboardingSeen(false);
    setUser({ id: 'owner', name: 'Hashmi', role: 'owner' });
    setReady(true);
  }, []);
  const [stack, setStack] = useState<Route[]>([{ name: 'Home', params: {} }]);
  const [user, setUser] = useState<SessionUser | null>(null);
  const [onboardingSeen, setOnboardingSeen] = useState<boolean | null>(null);
  const [settings, setSettings] = useState<ShopSettings | null>(null);
  const [cart, setCartState] = useState<CartLine[]>([]);
  const [version, setVersion] = useState(0);
  const [toastState, setToastState] = useState<{ msg: string; key: number } | null>(null);
  const [scanner, setScanner] = useState<ScannerRequest | null>(null);
  const [catalogueStatus, setCatalogueStatus] = useState<CatalogueStatus>({
    stage: 'idle', progress: 0, count: 0, error: '', marker: '',
  });
  const [syncStatus, setSyncStatus] = useState<SyncUiStatus>({
    state: 'pending', pending: 0, lastSyncAt: 0, message: '',
  });
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const syncBusy = useRef(false);
  const wasOffline = useRef(true);
  /** Last automatic sync attempt (debounce for requestAutoSync). */
  const lastAutoSyncAt = useRef(0);

  const route = stack[stack.length - 1];

  const reloadSettings = useCallback(async () => {
    const s = await getShopSettings();
    setSettings(s);
  }, []);

  const refreshSyncStatus = useCallback(async () => {
    try {
      const snap = await getSyncSnapshot();
      setSyncStatus((prev) => {
        // Bug 1: never clobber a real sync error. The snapshot carries the
        // actual per-row error (snap.lastError, from the outbox). When
        // changes are queued AND that error exists, state stays 'error'
        // with the real message visible — across refreshes and restarts —
        // until a retry succeeds and drains the queue. Queue rows are only
        // deleted after a confirmed push and pushes upsert by id, so the
        // retry (runSync with force) is idempotent: nothing lost/duplicated.
        const snapErr = snap.configured && snap.pending > 0 && !!snap.lastError;
        const isErr = snapErr || (prev.state === 'error' && snap.configured && snap.pending > 0);
        return {
          state: prev.state === 'syncing' ? 'syncing'
            : isErr ? 'error'
            : snap.configured ? (snap.pending > 0 ? 'pending' : prev.state === 'synced' ? 'synced' : 'pending')
            : 'not-configured',
          pending: snap.pending,
          lastSyncAt: snap.lastSyncAt,
          message: prev.message || snap.lastError || '',
          configured: snap.configured,
          signedInEmail: snap.signedInEmail,
          stuck: snap.stuck,
          lastError: snap.lastError,
        };
      });
    } catch { /* keep previous */ }
  }, []);

  const [catalogueFilters, setCatalogueFiltersState] = useState<CatalogueFilters>({});
  const setCatalogueFilters = useCallback((f: CatalogueFilters) => setCatalogueFiltersState(f || {}), []);
  const clearCatalogueFilters = useCallback(() => setCatalogueFiltersState({}), []);

  const catalogueRetry = useCallback(() => {
    void import('./catalogue').then((m) => {
      m.subscribeCatalogue(setCatalogueStatus);
      // A23: never leave an unhandled rejection. Extraction failure is
      // surfaced through catalogue status (the Catalogue screen shows retry).
      void m.reextractCatalogue().catch(() => undefined);
    }).catch(() => {
      // A23: honest failure toast instead of a silent swallow.
      toast('Catalogue failed to load \u2014 check storage space, then tap retry');
    });
  }, []);

  const runSync = useCallback(async (fullBackup?: boolean, force?: boolean) => {
    if (syncBusy.current) return;
    syncBusy.current = true;
    setSyncStatus((p) => ({ ...p, state: 'syncing' }));
    try {
      const report = await syncNow({ fullBackup, force: force ?? fullBackup });
      setSyncStatus((p) => ({
        ...p,
        state: report.state,
        pending: report.pending,
        lastSyncAt: report.lastSyncAt,
        message: report.message,
        lastError: report.state === 'synced' ? '' : (report.message || p.lastError || ''),
      }));
      if (report.state === 'synced' && (report.pushed > 0 || report.pulled > 0)) {
        setVersion((v) => v + 1);
      }
      return report;
    } finally {
      syncBusy.current = false;
    }
  }, []);

  /**
   * v1.2.5: ONE debounced entry point for every automatic sync trigger (app
   * open, reconnect, sign-in, key change). `shouldAutoSync` keeps offline /
   * signed-out / just-tried cases quiet, so a burst of events cannot hammer the
   * network, and the queue is never lost — it simply uploads on the next pass.
   */
  const requestAutoSync = useCallback(async (reason: string) => {
    try {
      const snap = await getSyncSnapshot().catch(() => null);
      const cfg = await import('./supabase').then((m) => m.getSupabaseConfig()).catch(() => null);
      const email = await import('./supabase').then((m) => m.currentUserEmail()).catch(() => null);
      const decision = shouldAutoSync({
        configured: !!cfg?.configured,
        signedIn: !!email,
        online: true,
        pending: snap?.pending || 0,
        now: Date.now(),
        lastAttemptAt: lastAutoSyncAt.current,
      });
      if (!decision.run) return;
      lastAutoSyncAt.current = Date.now();
      await runSync(false);
      await refreshSyncStatus();
      void reason;
    } catch {
      // Auto-sync is a convenience: a failure here is reported by the status
      // line, never by a crash.
    }
  }, [refreshSyncStatus, runSync]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        if (!cancelled) setBootStage('database');
        await initDB();
        if (!cancelled) setBootStage('shop');
        const s = await getShopSettings();
        const c = await getCart();
        const obSeen = await getSetting('onboarding_seen', '').catch(() => '');
        if (!cancelled) {
          setSettings(s);
          setCartState(c);
          // v1.1.3: no launch PIN gate — open straight into Owner view.
          setUser({ id: 'owner', name: s.shopName || (s.ownerName && !s.ownerName.includes('@') ? s.ownerName : '') || 'Hashmi', role: 'owner' });
          setOnboardingSeen(obSeen === '1');
        }
      } catch (e: any) {
        // Honest boot failure: the loading screen shows the real error with
        // Retry / Continue-anyway — never a silent trap or a fake-ready app.
        if (!cancelled) {
          setBootError(e?.message ? String(e.message) : 'Could not open the shop database on this device.');
        }
      } finally {
        if (!cancelled && !bootError) { setBootStage('ready'); setReady(true); }
      }
    })();
    return () => { cancelled = true; };
  }, [bootAttempt]);

  useEffect(() => {
    if (!ready) return;
    // Bundled offline catalogue: extract/validate in the background on first
    // launch (progress surfaces on Dashboard + Catalogue). Never blocks the app.
    let unsubCatalogue: (() => void) | undefined;
    void import('./catalogue').then((m) => {
      unsubCatalogue = m.subscribeCatalogue(setCatalogueStatus);
      setCatalogueStatus(m.getCatalogueStatus());
      void m.ensureCatalogue();
    }).catch(() => undefined);
    void refreshSyncStatus();
    // Sync on launch when online (previously only on offline→online toggles,
    // so a fresh launch with pending changes never synced until reconnect).
    void NetInfo.fetch().then((st) => {
      if (st.isConnected && st.isInternetReachable !== false) void requestAutoSync('launch');
    }).catch(() => undefined);
    // …and again whenever the app comes back to the foreground.
    const appSub = AppState.addEventListener('change', (state) => {
      if (state === 'active') void requestAutoSync('foreground');
    });
    const unsub = NetInfo.addEventListener((state) => {
      const online = !!state.isConnected && state.isInternetReachable !== false;
      if (online && wasOffline.current) {
        // Came back online — try a real sync once (fails honestly if not configured).
        void requestAutoSync('reconnect');
        // Also retry any queued barcode lookups (cache-only, never overwrites parts).
        void import('./lookup').then((m) => m.processLookupQueue()).catch(() => undefined);
      }
      wasOffline.current = !online;
    });
    return () => { unsub(); appSub.remove(); if (unsubCatalogue) unsubCatalogue(); };
  }, [ready, refreshSyncStatus, runSync, requestAutoSync]);

  const bump = useCallback(() => setVersion((v) => v + 1), []);

  const toast = useCallback((msg: string) => {
    setToastState({ msg, key: Date.now() });
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToastState(null), 2800);
  }, []);

  const navigate = useCallback((name: RouteName, params: Record<string, any> = {}) => {
    setStack((prev) => {
      if (TAB_ROOTS.includes(name)) return [{ name, params }];
      return [...prev, { name, params }];
    });
  }, []);

  const resetTo = useCallback((name: RouteName, params: Record<string, any> = {}) => {
    setStack([{ name, params }]);
  }, []);

  const goBack = useCallback(() => {
    setStack((prev) => (prev.length > 1 ? prev.slice(0, -1) : prev));
  }, []);

  // ── Session / roles ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
  // A4/A19 (v1.2.1 audit fix): there is NO PIN lock screen. The PinGate screen
  // and its setupOwner/unlockOwner/unlockStaff/changeOwnerPin API were dead
  // code (zero callers outside PinGate — grep-verified) and have been deleted.
  // Owner/staff is a role SWITCH (switchToOwner below), never an auth gate.
  // Stored PIN hashes are untouched: hashPin and existing SecureStore/DB
  // values are not modified; this provider simply no longer reads them.
  // Staff PINs remain managed and verified in the Staff screen (db.ts).

  const lock = useCallback(() => {
    setUser(null);
    setStack([{ name: 'Home', params: {} }]);
  }, []);

  // Role switch only (no launch PIN gate since v1.1.3). Staff PINs still
  // verify in the Staff screen; returning to Owner view is one tap here.
  const switchToOwner = useCallback(() => {
    void getShopSettings().then((s) => {
      const name = s.shopName || (s.ownerName && !s.ownerName.includes('@') ? s.ownerName : '') || 'Hashmi';
      setUser({ id: 'owner', name, role: 'owner' });
    }).catch(() => setUser({ id: 'owner', name: 'Hashmi', role: 'owner' }));
  }, []);



  // ── Settings / language ─────────────────────────────────────────────────────
  const setLanguage = useCallback(async (lang: Lang) => {
    await saveShopSettings({ language: lang });
    await reloadSettings();
  }, [reloadSettings]);

  const lang: Lang = settings?.language === 'hi' ? 'hi' : 'en';
  const t = useCallback((key: string) => tr(lang, key), [lang]);

  // ── Cart ────────────────────────────────────────────────────────────────────
  const persistCart = useCallback((next: CartLine[]) => {
    setCartState(next);
    void saveCart(next).catch(() => undefined);
  }, []);

  const addToCart = useCallback((itemId: string, qty = 1) => {
    setCartState((prev) => {
      const found = prev.find((l) => l.itemId === itemId);
      const next = found
        ? prev.map((l) => (l.itemId === itemId ? { ...l, qty: l.qty + qty } : l))
        : [...prev, { itemId, qty }];
      void saveCart(next).catch(() => undefined);
      return next;
    });
  }, []);

  const setCartQty = useCallback((itemId: string, qty: number) => {
    setCartState((prev) => {
      const next = qty <= 0
        ? prev.filter((l) => l.itemId !== itemId)
        : prev.map((l) => (l.itemId === itemId ? { ...l, qty } : l));
      void saveCart(next).catch(() => undefined);
      return next;
    });
  }, [persistCart]);

  const setCartRate = useCallback((itemId: string, rate: number | undefined) => {
    setCartState((prev) => {
      const next = prev.map((l) => (l.itemId === itemId ? { ...l, rate: rate !== undefined && rate >= 0 ? round2Safe(rate) : undefined } : l));
      void saveCart(next).catch(() => undefined);
      return next;
    });
  }, []);

  const removeFromCart = useCallback((itemId: string) => {
    setCartState((prev) => {
      const next = prev.filter((l) => l.itemId !== itemId);
      void saveCart(next).catch(() => undefined);
      return next;
    });
  }, []);

  const clearCart = useCallback(() => persistCart([]), [persistCart]);

  // ── Scanner ─────────────────────────────────────────────────────────────────
  const openScanner = useCallback((req: ScannerRequest) => setScanner(req), []);
  const closeScanner = useCallback(() => setScanner(null), []);

  const completeOnboarding = useCallback(async () => {
    try { await setSetting('onboarding_seen', '1'); } catch { /* still hide for this session */ }
    setOnboardingSeen(true);
  }, []);

  const value: StoreValue = {
    ready, bootStage, bootProgress: bootProgressForStage(bootStage, ready), bootError, retryBoot, continueAfterBootError,
    onboardingSeen, completeOnboarding, route, navDepth: stack.length, navigate, goBack, resetTo,
    user, isOwner: user?.role === 'owner',
    lock, switchToOwner,
    settings, reloadSettings, setLanguage, lang, t,
    cart, addToCart, setCartQty, setCartRate, removeFromCart, clearCart,
    version, bump, toast,
    toastMsg: toastState?.msg ?? null, toastKey: toastState?.key ?? 0,
    scanner, openScanner, closeScanner,
    syncStatus, refreshSyncStatus, runSync, requestAutoSync,
    catalogueStatus, catalogueRetry, catalogueFilters, setCatalogueFilters, clearCatalogueFilters,
  };

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
