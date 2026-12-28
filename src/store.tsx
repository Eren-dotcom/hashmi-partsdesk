// ── App store ──────────────────────────────────────────────────────────────────
// Navigation stack, PIN session (owner/staff), settings + language, cart,
// scanner requests, toast, and sync status. SQLite (db.ts) remains the data
// layer — this store only holds session/UI state.

import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import NetInfo from '@react-native-community/netinfo';
import { AppState } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import {
  getCart,
  getSetting,
  getShopSettings,
  hashPin,
  initDB,
  listStaff,
  saveCart,
  saveShopSettings,
  setSetting,
  verifyStaffPin,
} from './db';
import { getSyncSnapshot, syncNow, type SyncReport, type SyncStateName } from './sync';
import type { CartLine, ShopSettings } from './types';
import { tr, type Lang } from './i18n';
import { round2 as round2Safe, uid } from './format';

export type RouteName =
  | 'Home' | 'Inventory' | 'Billing' | 'More'
  | 'ItemDetail' | 'AddPart' | 'Invoices' | 'InvoiceView'
  | 'LowStock' | 'Khata' | 'Suppliers' | 'SupplierOcr'
  | 'Returns' | 'Locations' | 'Transfer' | 'Labels'
  | 'Earnings' | 'Staff' | 'Settings' | 'Movements' | 'BulkScan' | 'CodeLookup'
  | 'LinkImport' | 'Catalog' | 'BulkImport';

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
}

interface StoreValue {
  ready: boolean;
  onboardingSeen: boolean | null;
  completeOnboarding: () => Promise<void>;
  route: Route;
  navDepth: number;
  navigate: (name: RouteName, params?: Record<string, any>) => void;
  goBack: () => void;
  resetTo: (name: RouteName, params?: Record<string, any>) => void;
  user: SessionUser | null;
  isOwner: boolean;
  hasOwnerPin: boolean;
  setupOwner: (pin: string, ownerName: string) => Promise<void>;
  unlockOwner: (pin: string) => Promise<boolean>;
  unlockStaff: (staffId: string, pin: string) => Promise<boolean>;
  lock: () => void;
  changeOwnerPin: (current: string, next: string) => Promise<boolean>;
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
  refreshSyncStatus: () => Promise<void>;
  runSync: (fullBackup?: boolean, force?: boolean) => Promise<SyncReport | undefined>;
}

const Ctx = createContext<StoreValue | null>(null);

export function useStore(): StoreValue {
  const v = useContext(Ctx);
  if (!v) throw new Error('useStore outside provider');
  return v;
}

const TAB_ROOTS: RouteName[] = ['Home', 'Inventory', 'Billing', 'More'];
const OWNER_SALT_KEY = 'hashmi_owner_salt';
const OWNER_HASH_KEY = 'hashmi_owner_pin_hash';

export function HashmiProvider({ children }: { children: React.ReactNode }) {
  const [ready, setReady] = useState(false);
  const [stack, setStack] = useState<Route[]>([{ name: 'Home', params: {} }]);
  const [user, setUser] = useState<SessionUser | null>(null);
  const [hasOwnerPin, setHasOwnerPin] = useState(false);
  const [onboardingSeen, setOnboardingSeen] = useState<boolean | null>(null);
  const [settings, setSettings] = useState<ShopSettings | null>(null);
  const [cart, setCartState] = useState<CartLine[]>([]);
  const [version, setVersion] = useState(0);
  const [toastState, setToastState] = useState<{ msg: string; key: number } | null>(null);
  const [scanner, setScanner] = useState<ScannerRequest | null>(null);
  const [syncStatus, setSyncStatus] = useState<SyncUiStatus>({
    state: 'pending', pending: 0, lastSyncAt: 0, message: '',
  });
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const syncBusy = useRef(false);
  const wasOffline = useRef(true);

  const route = stack[stack.length - 1];

  const reloadSettings = useCallback(async () => {
    const s = await getShopSettings();
    setSettings(s);
  }, []);

  const refreshSyncStatus = useCallback(async () => {
    try {
      const snap = await getSyncSnapshot();
      setSyncStatus((prev) => ({
        state: prev.state === 'syncing' ? 'syncing' : snap.configured ? (snap.pending > 0 ? 'pending' : prev.state === 'synced' ? 'synced' : 'pending') : 'not-configured',
        pending: snap.pending,
        lastSyncAt: snap.lastSyncAt,
        message: prev.message,
      }));
    } catch { /* keep previous */ }
  }, []);

  const runSync = useCallback(async (fullBackup?: boolean, force?: boolean) => {
    if (syncBusy.current) return;
    syncBusy.current = true;
    setSyncStatus((p) => ({ ...p, state: 'syncing' }));
    try {
      const report = await syncNow({ fullBackup, force: force ?? fullBackup });
      setSyncStatus({
        state: report.state,
        pending: report.pending,
        lastSyncAt: report.lastSyncAt,
        message: report.message,
      });
      if (report.state === 'synced' && (report.pushed > 0 || report.pulled > 0)) {
        setVersion((v) => v + 1);
      }
      return report;
    } finally {
      syncBusy.current = false;
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        await initDB();
        const s = await getShopSettings();
        const c = await getCart();
        const salt = await SecureStore.getItemAsync(OWNER_SALT_KEY).catch(() => null);
        const obSeen = await getSetting('onboarding_seen', '').catch(() => '');
        if (!cancelled) {
          setSettings(s);
          setCartState(c);
          setHasOwnerPin(!!salt);
          // v1.1.3: no launch PIN gate — open straight into Owner view.
          setUser({ id: 'owner', name: s.shopName || (s.ownerName && !s.ownerName.includes('@') ? s.ownerName : '') || 'Hashmi', role: 'owner' });
          setOnboardingSeen(obSeen === '1');
        }
      } catch {
        // DB init failure: still open the gate (onboarding/PIN will surface
        // per-action errors) instead of trapping the user on the splash.
        if (!cancelled) { setOnboardingSeen(false); setHasOwnerPin(false); setUser({ id: 'owner', name: 'Hashmi', role: 'owner' }); }
      } finally {
        if (!cancelled) setReady(true);
      }
    })();
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (!ready) return;
    void refreshSyncStatus();
    // Sync on launch when online (previously only on offline→online toggles,
    // so a fresh launch with pending changes never synced until reconnect).
    void NetInfo.fetch().then((st) => {
      if (st.isConnected && st.isInternetReachable !== false) void runSync(false);
    }).catch(() => undefined);
    // …and again whenever the app comes back to the foreground.
    const appSub = AppState.addEventListener('change', (state) => {
      if (state === 'active') void runSync(false);
    });
    const unsub = NetInfo.addEventListener((state) => {
      const online = !!state.isConnected && state.isInternetReachable !== false;
      if (online && wasOffline.current) {
        // Came back online — try a real sync once (fails honestly if not configured).
        void runSync(false);
        // Also retry any queued barcode lookups (cache-only, never overwrites parts).
        void import('./lookup').then((m) => m.processLookupQueue()).catch(() => undefined);
      }
      wasOffline.current = !online;
    });
    return () => { unsub(); appSub.remove(); };
  }, [ready, refreshSyncStatus, runSync]);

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

  // ── Session / PINs ──────────────────────────────────────────────────────────
  const setupOwner = useCallback(async (pin: string, ownerName: string) => {
    const salt = uid();
    await SecureStore.setItemAsync(OWNER_SALT_KEY, salt);
    await SecureStore.setItemAsync(OWNER_HASH_KEY, hashPin(pin, salt));
    setHasOwnerPin(true);
    const name = ownerName.trim() || 'Hashmi';
    await saveShopSettings({ ownerName: name });
    await reloadSettings();
    setUser({ id: 'owner', name, role: 'owner' });
  }, [reloadSettings]);

  const unlockOwner = useCallback(async (pin: string) => {
    const salt = await SecureStore.getItemAsync(OWNER_SALT_KEY).catch(() => null);
    const hash = await SecureStore.getItemAsync(OWNER_HASH_KEY).catch(() => null);
    if (!salt || !hash) return false;
    if (hashPin(pin, salt) !== hash) return false;
    const s = await getShopSettings().catch(() => null);
    setUser({ id: 'owner', name: s?.shopName || (s?.ownerName && !s.ownerName.includes('@') ? s.ownerName : '') || 'Hashmi', role: 'owner' });
    return true;
  }, []);

  const unlockStaff = useCallback(async (staffId: string, pin: string) => {
    const ok = await verifyStaffPin(staffId, pin).catch(() => false);
    if (!ok) return false;
    const staff = await listStaff().catch(() => []);
    const m = staff.find((x) => x.id === staffId);
    setUser({ id: staffId, name: m?.name || 'Staff', role: 'staff' });
    return true;
  }, []);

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

  const changeOwnerPin = useCallback(async (current: string, next: string) => {
    const ok = await unlockOwner(current);
    if (!ok) return false;
    const salt = await SecureStore.getItemAsync(OWNER_SALT_KEY);
    if (!salt) return false;
    await SecureStore.setItemAsync(OWNER_HASH_KEY, hashPin(next, salt));
    return true;
  }, [unlockOwner]);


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
    ready, onboardingSeen, completeOnboarding, route, navDepth: stack.length, navigate, goBack, resetTo,
    user, isOwner: user?.role === 'owner', hasOwnerPin,
    setupOwner, unlockOwner, unlockStaff, lock, changeOwnerPin, switchToOwner,
    settings, reloadSettings, setLanguage, lang, t,
    cart, addToCart, setCartQty, setCartRate, removeFromCart, clearCart,
    version, bump, toast,
    toastMsg: toastState?.msg ?? null, toastKey: toastState?.key ?? 0,
    scanner, openScanner, closeScanner,
    syncStatus, refreshSyncStatus, runSync,
  };

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
