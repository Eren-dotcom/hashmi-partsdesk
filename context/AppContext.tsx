import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import * as SecureStore from 'expo-secure-store';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Platform } from 'react-native';
import { getDb, clearAllData, exportAllData, importAllData, exportItemsCSV } from '../lib/database';
import * as repo from '../lib/repo';
import { Category, DashboardStats, Role, ScanContext, ShopSettings } from '../lib/types';
import { t, I18nKey, Lang as LangType } from '../lib/i18n';

type ToastState = { message: string; type: 'info' | 'success' | 'error'; visible: boolean };

interface AppContextValue {
  ready: boolean;
  role: Role;
  pinReady: boolean;
  hasPinSetup: boolean;
  settings: ShopSettings | null;
  categories: Category[];
  stats: DashboardStats;
  lang: LangType;
  toast: ToastState;
  scanContext: ScanContext | null;
  refreshAll: () => Promise<void>;
  refreshStats: () => Promise<void>;
  showToast: (message: string, type?: 'info' | 'success' | 'error') => void;
  hideToast: () => void;
  setLanguage: (l: LangType) => Promise<void>;
  tr: (key: I18nKey) => string;
  isOwner: boolean;
  setupPins: (ownerPin: string, staffPin: string) => Promise<void>;
  loginWithPin: (pin: string) => Promise<boolean>;
  logoutToPin: () => void;
  updateShop: (patch: Partial<ShopSettings>) => Promise<void>;
  setScanContext: (ctx: ScanContext | null) => void;
  clearData: () => Promise<void>;
  exportBackup: () => Promise<any>;
  importBackup: (data: any) => Promise<void>;
  exportCsv: () => Promise<string>;
  repo: typeof repo;
}

const AppContext = createContext<AppContextValue | null>(null);

const PIN_OWNER_KEY = 'hashmi_owner_pin';
const PIN_STAFF_KEY = 'hashmi_staff_pin';
const ROLE_KEY = 'hashmi_role';
const PIN_SETUP_KEY = 'hashmi_pin_setup';

async function secureSet(key: string, value: string) {
  if (Platform.OS === 'web') {
    await AsyncStorage.setItem(key, value);
    return;
  }
  await SecureStore.setItemAsync(key, value);
}

async function secureGet(key: string) {
  if (Platform.OS === 'web') {
    return AsyncStorage.getItem(key);
  }
  return SecureStore.getItemAsync(key);
}

async function secureDel(key: string) {
  if (Platform.OS === 'web') {
    await AsyncStorage.removeItem(key);
    return;
  }
  await SecureStore.deleteItemAsync(key);
}

const emptyStats: DashboardStats = {
  itemCount: 0,
  totalQty: 0,
  stockValue: 0,
  lowStock: 0,
  outOfStock: 0,
  todayIn: 0,
  todayOut: 0,
  todaySales: 0,
  todayEarning: 0,
  pendingUdhaar: 0,
};

export function AppProvider({ children }: { children: React.ReactNode }) {
  const [ready, setReady] = useState(false);
  const [role, setRole] = useState<Role>('owner');
  const [pinReady, setPinReady] = useState(false);
  const [authed, setAuthed] = useState(false);
  const [settings, setSettings] = useState<ShopSettings | null>(null);
  const [categories, setCategories] = useState<Category[]>([]);
  const [stats, setStats] = useState<DashboardStats>(emptyStats);
  const [lang, setLang] = useState<LangType>('en');
  const [toast, setToast] = useState<ToastState>({ message: '', type: 'info', visible: false });
  const [scanContext, setScanContext] = useState<ScanContext | null>(null);

  const refreshStats = useCallback(async () => {
    try {
      const s = await repo.getDashboardStats();
      setStats(s);
    } catch {
      /* ignore */
    }
  }, []);

  const refreshAll = useCallback(async () => {
    const [st, cats] = await Promise.all([repo.getSettings(), repo.getCategories()]);
    setSettings(st);
    setCategories(cats);
    setLang((st.language as LangType) || 'en');
    await refreshStats();
  }, [refreshStats]);

  useEffect(() => {
    (async () => {
      try {
        await getDb();
        const setup = await secureGet(PIN_SETUP_KEY);
        setPinReady(setup === '1');
        if (setup === '1') {
          setAuthed(false);
        } else {
          setAuthed(true);
          setRole('owner');
        }
        await refreshAll();
      } catch (e) {
        console.warn('Init error', e);
      } finally {
        setReady(true);
      }
    })();
  }, [refreshAll]);

  const showToast = useCallback((message: string, type: 'info' | 'success' | 'error' = 'info') => {
    setToast({ message, type, visible: true });
  }, []);

  const hideToast = useCallback(() => setToast((t) => ({ ...t, visible: false })), []);

  const setLanguage = useCallback(async (l: LangType) => {
    setLang(l);
    await repo.updateSettings({ language: l });
    setSettings((s) => (s ? { ...s, language: l } : s));
  }, []);

  const tr = useCallback((key: I18nKey) => t(lang, key), [lang]);

  const setupPins = useCallback(async (ownerPin: string, staffPin: string) => {
    if (ownerPin.length < 4 || staffPin.length < 4) throw new Error('PIN must be at least 4 digits');
    if (ownerPin === staffPin) throw new Error('Owner and staff PINs must differ');
    await secureSet(PIN_OWNER_KEY, ownerPin);
    await secureSet(PIN_STAFF_KEY, staffPin);
    await secureSet(PIN_SETUP_KEY, '1');
    await secureSet(ROLE_KEY, 'owner');
    setPinReady(true);
    setRole('owner');
    setAuthed(true);
  }, []);

  const loginWithPin = useCallback(async (pin: string) => {
    const owner = await secureGet(PIN_OWNER_KEY);
    const staff = await secureGet(PIN_STAFF_KEY);
    if (pin === owner) {
      setRole('owner');
      setAuthed(true);
      await secureSet(ROLE_KEY, 'owner');
      return true;
    }
    if (pin === staff) {
      setRole('staff');
      setAuthed(true);
      await secureSet(ROLE_KEY, 'staff');
      return true;
    }
    return false;
  }, []);

  const logoutToPin = useCallback(() => {
    if (pinReady) setAuthed(false);
  }, [pinReady]);

  const updateShop = useCallback(async (patch: Partial<ShopSettings>) => {
    await repo.updateSettings(patch);
    await refreshAll();
  }, [refreshAll]);

  const clearDataFn = useCallback(async () => {
    await clearAllData();
    await refreshAll();
  }, [refreshAll]);

  const value = useMemo<AppContextValue>(
    () => ({
      ready: ready && (authed || !pinReady),
      role,
      pinReady: pinReady && !authed,
      hasPinSetup: pinReady,
      settings,
      categories,
      stats,
      lang,
      toast,
      scanContext,
      refreshAll,
      refreshStats,
      showToast,
      hideToast,
      setLanguage,
      tr,
      isOwner: role === 'owner',
      setupPins,
      loginWithPin,
      logoutToPin,
      updateShop,
      setScanContext,
      clearData: clearDataFn,
      exportBackup: exportAllData,
      importBackup: async (data) => {
        await importAllData(data);
        await refreshAll();
      },
      exportCsv: exportItemsCSV,
      repo,
    }),
    [
      ready,
      authed,
      pinReady,
      role,
      settings,
      categories,
      stats,
      lang,
      toast,
      scanContext,
      refreshAll,
      refreshStats,
      showToast,
      hideToast,
      setLanguage,
      tr,
      setupPins,
      loginWithPin,
      logoutToPin,
      updateShop,
      clearDataFn,
    ]
  );

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useApp() {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp outside provider');
  return ctx;
}
