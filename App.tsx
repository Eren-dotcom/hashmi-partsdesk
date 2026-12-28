// ── HASHMI · Mechanical & Car Spare Parts Inventory + Billing ─────────────────
// Splash shows the H logo + HASHMI name on lime (never blank). After unlock:
// Home / Inventory / SCAN / Billing / More floating pill nav.

import { useCallback, useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Animated, BackHandler, Pressable, Text, View } from 'react-native';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { useFonts } from 'expo-font';
import { Inter_400Regular, Inter_700Bold, Inter_900Black } from '@expo-google-fonts/inter';
import { Poppins_700Bold, Poppins_800ExtraBold, Poppins_900Black } from '@expo-google-fonts/poppins';
import { HashmiProvider, useStore } from './src/store';
import { F, HLogo, Sticker } from './src/components';
import { Halftone } from './src/art';
import Constants from 'expo-constants';
import { COLORS } from './src/constants';
import { OnboardingScreen } from './src/screens/Onboarding';
import { ScannerScreen } from './src/screens/ScannerScreen';
import { DashboardScreen } from './src/screens/Dashboard';
import { InventoryScreen } from './src/screens/Inventory';
import { ItemDetailScreen } from './src/screens/ItemDetail';
import { AddPartScreen } from './src/screens/AddPart';
import { BillingScreen } from './src/screens/Billing';
import { InvoiceViewScreen } from './src/screens/InvoiceView';
import { InvoicesScreen } from './src/screens/Invoices';
import { LowStockScreen } from './src/screens/LowStock';
import { KhataScreen } from './src/screens/Khata';
import { SuppliersScreen } from './src/screens/Suppliers';
import { SupplierOcrScreen } from './src/screens/SupplierOcr';
import { ReturnsScreen } from './src/screens/Returns';
import { LocationsScreen } from './src/screens/Locations';
import { TransferScreen } from './src/screens/Transfer';
import { LabelsScreen } from './src/screens/Labels';
import { BulkScanScreen } from './src/screens/BulkScan';
import { CodeLookupScreen } from './src/screens/CodeLookup';
import { LinkImportScreen } from './src/screens/LinkImport';
import { CatalogScreen } from './src/screens/Catalog';
import { BulkImportScreen } from './src/screens/BulkImport';
import { MovementsScreen } from './src/screens/Movements';
import { EarningsScreen } from './src/screens/Earnings';
import { StaffScreen } from './src/screens/Staff';
import { SettingsScreen } from './src/screens/Settings';
import { MoreScreen } from './src/screens/More';
import { getItemByCode } from './src/db';

SplashScreen.preventAutoHideAsync().catch(() => undefined);

const SPLASH_TIPS = ['Scan = no typing', 'Hisab clear', 'Check low stock'];
const SPLASH_MIN_MS = 1400;
const SPLASH_MIN_REDUCE_MS = 1200;
const SPLASH_HARD_CAP_MS = 1650;
const SPLASH_EXIT_MS = 250;
const APP_VERSION_LABEL = `v${Constants.expoConfig?.version ?? '1.1.3'}`;

function SplashHalftoneCorners() {
  return (
    <>
      <View pointerEvents="none" style={{ position: 'absolute', top: 0, right: 0 }}>
        <Halftone width={180} height={150} spacing={14} maxR={4.6} opacity={0.5} />
      </View>
      <View pointerEvents="none" style={{ position: 'absolute', bottom: 0, left: 0, opacity: 0.55 }}>
        <Halftone width={150} height={120} spacing={14} maxR={4} opacity={0.6} />
      </View>
    </>
  );
}

function SplashBar({ progress }: { progress: Animated.AnimatedInterpolation<string> }) {
  return (
    <View style={{
      width: 232, height: 20, borderWidth: 3, borderColor: COLORS.black, borderRadius: 10,
      backgroundColor: COLORS.white, marginTop: 28, overflow: 'hidden',
      shadowColor: COLORS.black, shadowOffset: { width: 4, height: 4 }, shadowOpacity: 1, shadowRadius: 0, elevation: 3,
    }}>
      <Animated.View style={{ height: '100%', width: progress, backgroundColor: COLORS.lime }} />
    </View>
  );
}

/** Static composed splash — used if data is still loading after the animated
 *  splash exits (hands off to sticker layouts rather than holding the splash),
 *  and as the Reduce-Motion composition. */
function SplashStatic() {
  const insets = useSafeAreaInsets();
  const full = useRef(new Animated.Value(1)).current;
  const width = full.interpolate({ inputRange: [0, 1], outputRange: ['0%', '100%'] });
  return (
    <View style={{ flex: 1, backgroundColor: COLORS.lime, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 30 }}>
      <SplashHalftoneCorners />
      <HLogo size={118} />
      <Text style={{ fontFamily: F.black, fontSize: 44, color: COLORS.black, letterSpacing: 2, marginTop: 18 }}>HASHMI</Text>
      <Text style={{ fontFamily: F.bodyBlack, fontSize: 13, color: COLORS.black, marginTop: 6, letterSpacing: 0.6 }}>
        Stock. Scan. Sell. Sorted.
      </Text>
      <SplashBar progress={width} />
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 16, height: 26 }}>
        <Sticker text="TIP" variant="purple" />
        <Text style={{ fontFamily: F.bodyBold, fontSize: 13, color: COLORS.black }}>{SPLASH_TIPS[0]}</Text>
      </View>
      <Text numberOfLines={1} style={{ position: 'absolute', bottom: insets.bottom + 12, left: 0, right: 0, textAlign: 'center', fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.black, opacity: 0.75 }}>
        {APP_VERSION_LABEL}
      </Text>
    </View>
  );
}

/**
 * Animated splash (≤ ~1.9s worst case incl. exit):
 *  t=0ms      lime frame + halftone corners; H at 0.72 scale / -5°
 *  0–550ms    H springs to 1 with overshoot, rotation settles to 0°
 *  120–700ms  HASHMI letters stagger in (70ms apart, rise + fade + scale)
 *  ~620ms     tagline fades/rises in
 *  0–1250ms   lime bar fills to 82%; jumps to 100% when real data is ready
 *  every 640ms tip rotates (Scan = no typing / Hisab clear / Check low stock)
 *  exit       at max(ready, 1400ms) or hard cap 1650ms: fade + slight scale
 *             out over 250ms, then hand off (onboarding/PIN/app gates below).
 * Reduce Motion: fully static composed frame, exits at ready or 1200ms.
 */
function AnimatedSplash({ ready, onDone }: { ready: boolean; onDone: () => void }) {
  const insets = useSafeAreaInsets();
  const [reduce, setReduce] = useState<boolean | null>(null);
  const [tipIndex, setTipIndex] = useState(0);

  const rootOpacity = useRef(new Animated.Value(1)).current;
  const rootScale = useRef(new Animated.Value(1)).current;
  const hAnim = useRef(new Animated.Value(0)).current;
  const tagAnim = useRef(new Animated.Value(0)).current;
  const barAnim = useRef(new Animated.Value(0)).current;
  const tipAnim = useRef(new Animated.Value(1)).current;
  const lettersRef = useRef<Array<Animated.Value>>([]);
  if (!lettersRef.current.length) {
    lettersRef.current = 'HASHMI'.split('').map(() => new Animated.Value(0));
  }
  const startedAtRef = useRef(Date.now());
  const exitingRef = useRef(false);
  const reduceRef = useRef<boolean>(false);
  reduceRef.current = reduce === true;
  const readyRef = useRef(ready);
  readyRef.current = ready;

  // Hide the native splash immediately: the first animated frame (lime bg +
  // centered H artwork) closely matches the native splash image/colour.
  useEffect(() => {
    SplashScreen.hideAsync().catch(() => undefined);
  }, []);

  useEffect(() => {
    let alive = true;
    AccessibilityInfo.isReduceMotionEnabled()
      .then((v) => { if (alive) setReduce(v === true); })
      .catch(() => { if (alive) setReduce(false); });
    return () => { alive = false; };
  }, []);

  // Entrance choreography (skipped wholesale under Reduce Motion).
  useEffect(() => {
    if (reduce === null) return;
    if (reduce) {
      hAnim.setValue(1); tagAnim.setValue(1); barAnim.setValue(1); tipAnim.setValue(1);
      lettersRef.current.forEach((v) => v.setValue(1));
      return;
    }
    Animated.spring(hAnim, { toValue: 1, friction: 4.5, tension: 110, useNativeDriver: true }).start();
    lettersRef.current.forEach((v, i) => {
      Animated.spring(v, { toValue: 1, friction: 6, tension: 160, delay: 120 + i * 70, useNativeDriver: true }).start();
    });
    Animated.timing(tagAnim, { toValue: 1, duration: 350, delay: 620, useNativeDriver: true }).start();
    Animated.timing(barAnim, { toValue: 0.82, duration: 1250, useNativeDriver: false }).start();
  }, [reduce, hAnim, tagAnim, barAnim, tipAnim]);

  // Bar completes as soon as the real app data is ready.
  useEffect(() => {
    if (ready && reduce === false) {
      Animated.timing(barAnim, { toValue: 1, duration: 220, useNativeDriver: false }).start();
    }
  }, [ready, reduce, barAnim]);

  // Rotating tips.
  useEffect(() => {
    if (reduce !== false) return;
    const id = setInterval(() => { if (!exitingRef.current) setTipIndex((i) => (i + 1) % SPLASH_TIPS.length); }, 640);
    return () => clearInterval(id);
  }, [reduce]);

  useEffect(() => {
    tipAnim.setValue(0);
    Animated.timing(tipAnim, { toValue: 1, duration: 220, useNativeDriver: true }).start();
  }, [tipIndex, tipAnim]);

  // Exit watcher: never hold the splash past the hard cap.
  useEffect(() => {
    const id = setInterval(() => {
      if (exitingRef.current) return;
      const elapsed = Date.now() - startedAtRef.current;
      const minMs = reduceRef.current ? SPLASH_MIN_REDUCE_MS : SPLASH_MIN_MS;
      if ((readyRef.current && elapsed >= minMs) || elapsed >= SPLASH_HARD_CAP_MS) {
        exitingRef.current = true;
        clearInterval(id);
        barAnim.stopAnimation();
        Animated.timing(barAnim, { toValue: 1, duration: 140, useNativeDriver: false }).start();
        const anims: Animated.CompositeAnimation[] = [
          Animated.timing(rootOpacity, { toValue: 0, duration: SPLASH_EXIT_MS, useNativeDriver: true }),
        ];
        if (!reduceRef.current) {
          anims.push(Animated.timing(rootScale, { toValue: 0.97, duration: SPLASH_EXIT_MS, useNativeDriver: true }));
        }
        Animated.parallel(anims).start(() => onDone());
      }
    }, 70);
    return () => clearInterval(id);
  }, [barAnim, rootOpacity, rootScale, onDone]);

  const hScale = hAnim.interpolate({ inputRange: [0, 1], outputRange: [0.72, 1] });
  const hRotate = hAnim.interpolate({ inputRange: [0, 1], outputRange: ['-5deg', '0deg'] });
  const barWidth = barAnim.interpolate({ inputRange: [0, 1], outputRange: ['4%', '100%'] });

  return (
    <View style={{ flex: 1, backgroundColor: COLORS.lime }}>
      <SplashHalftoneCorners />
      <Animated.View style={{
        flex: 1, opacity: rootOpacity, transform: [{ scale: rootScale }],
        alignItems: 'center', justifyContent: 'center', paddingHorizontal: 30,
      }}>
        <Animated.View style={{ transform: [{ scale: hScale }, { rotate: hRotate }] }}>
          <HLogo size={118} />
        </Animated.View>
        <View style={{ flexDirection: 'row', marginTop: 18 }}>
          {'HASHMI'.split('').map((ch, i) => {
            const v = lettersRef.current[i];
            return (
              <Animated.View
                key={i}
                style={{
                  opacity: v,
                  transform: [
                    { translateY: v.interpolate({ inputRange: [0, 1], outputRange: [16, 0] }) },
                    { scale: v.interpolate({ inputRange: [0, 1], outputRange: [0.6, 1] }) },
                  ],
                }}
              >
                <Text style={{ fontFamily: F.black, fontSize: 46, color: COLORS.black, letterSpacing: 2 }}>{ch}</Text>
              </Animated.View>
            );
          })}
        </View>
        <Animated.View style={{
          opacity: tagAnim,
          transform: [{ translateY: tagAnim.interpolate({ inputRange: [0, 1], outputRange: [10, 0] }) }],
        }}>
          <Text style={{ fontFamily: F.bodyBlack, fontSize: 13, color: COLORS.black, marginTop: 4, letterSpacing: 0.6 }}>
            Stock. Scan. Sell. Sorted.
          </Text>
        </Animated.View>
        <SplashBar progress={barWidth} />
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 16, height: 26 }}>
          <Sticker text="TIP" variant="purple" />
          <Animated.View style={{ opacity: tipAnim }}>
            <Text style={{ fontFamily: F.bodyBold, fontSize: 13, color: COLORS.black }}>{SPLASH_TIPS[tipIndex]}</Text>
          </Animated.View>
        </View>
      </Animated.View>
      <Text numberOfLines={1} style={{ position: 'absolute', bottom: insets.bottom + 12, left: 0, right: 0, textAlign: 'center', fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.black, opacity: 0.75 }}>
        {APP_VERSION_LABEL}
      </Text>
    </View>
  );
}

function RouteRenderer() {
  const store = useStore();
  const { name, params } = store.route;
  switch (name) {
    case 'Home': return <DashboardScreen />;
    case 'Inventory': return <InventoryScreen params={params} />;
    case 'Billing': return <BillingScreen />;
    case 'More': return <MoreScreen />;
    case 'ItemDetail': return <ItemDetailScreen params={params} />;
    case 'AddPart': return <AddPartScreen params={params} />;
    case 'Invoices': return <InvoicesScreen />;
    case 'InvoiceView': return <InvoiceViewScreen params={params} />;
    case 'LowStock': return <LowStockScreen />;
    case 'Khata': return <KhataScreen />;
    case 'Suppliers': return <SuppliersScreen params={params} />;
    case 'SupplierOcr': return <SupplierOcrScreen params={params} />;
    case 'Returns': return <ReturnsScreen params={params} />;
    case 'Locations': return <LocationsScreen />;
    case 'Transfer': return <TransferScreen params={params} />;
    case 'Labels': return <LabelsScreen params={params} />;
    case 'BulkScan': return <BulkScanScreen params={params} />;
    case 'CodeLookup': return <CodeLookupScreen params={params} />;
    case 'LinkImport': return <LinkImportScreen />;
    case 'Catalog': return <CatalogScreen params={params} />;
    case 'BulkImport': return <BulkImportScreen />;
    case 'Movements': return <MovementsScreen />;
    case 'Earnings': return <EarningsScreen />;
    case 'Staff': return <StaffScreen />;
    case 'Settings': return <SettingsScreen />;
    default: return <DashboardScreen />;
  }
}

function BottomNav() {
  const store = useStore();
  const insets = useSafeAreaInsets();
  const cartCount = store.cart.reduce((s, l) => s + l.qty, 0);

  const globalScan = () => {
    store.openScanner({
      title: 'Scan · Stock. Scan. Sell.',
      mode: 'single',
      defaultDirection: 'IN',
      onCode: async (code, qty, dir) => {
        const item = await getItemByCode(code);
        if (!item) {
          store.closeScanner();
          store.navigate('CodeLookup', { code });
          store.toast('New code — fetching real details…');
          return;
        }
        // Global scan = find mode: open the part. IN/OUT applied from its detail.
        void qty; void dir;
        store.closeScanner();
        store.navigate('ItemDetail', { itemId: item.id });
      },
    });
  };

  const itemBtn = (route: string, label: string, icon: string) => {
    const active = store.route.name === route;
    return (
      <Pressable
        onPress={() => store.resetTo(route as any, {})}
        style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 2, minHeight: 56, position: 'relative' }}
      >
        {active ? (
          <View style={{
            position: 'absolute', width: 52, height: 40, borderRadius: 12, backgroundColor: COLORS.lime,
            borderWidth: 2.5, borderColor: COLORS.black,
          }} />
        ) : null}
        <Text style={{ fontFamily: F.black, fontSize: 17, color: active ? COLORS.black : COLORS.white, zIndex: 1 }}>{icon}</Text>
        <Text style={{
          fontFamily: F.bodyBlack, fontSize: 9, letterSpacing: 0.5, zIndex: 1,
          color: active ? COLORS.black : COLORS.white,
        }}>{label}</Text>
      </Pressable>
    );
  };

  return (
    <View style={{
      position: 'absolute', left: 14, right: 14, bottom: insets.bottom + 10,
      backgroundColor: COLORS.black, borderWidth: 3, borderColor: COLORS.black, borderRadius: 999,
      flexDirection: 'row', alignItems: 'center', paddingHorizontal: 8, paddingVertical: 6,
      shadowColor: COLORS.black, shadowOffset: { width: 0, height: 5 }, shadowOpacity: 0.35, shadowRadius: 8, elevation: 8,
      zIndex: 20,
    }}>
      {itemBtn('Home', store.t('home').toUpperCase(), '⌂')}
      {itemBtn('Inventory', store.t('inventory').toUpperCase(), '▤')}
      <Pressable
        onPress={globalScan}
        style={{
          width: 62, height: 62, borderRadius: 31, marginHorizontal: 4, marginTop: -22,
          backgroundColor: COLORS.lime, borderWidth: 3, borderColor: COLORS.black,
          alignItems: 'center', justifyContent: 'center',
          shadowColor: COLORS.purple, shadowOffset: { width: 3, height: 4 }, shadowOpacity: 1, shadowRadius: 0, elevation: 6,
        }}
      >
        <Text style={{ fontFamily: F.black, fontSize: 10, color: COLORS.black }}>◎</Text>
        <Text style={{ fontFamily: F.black, fontSize: 12, color: COLORS.black }}>{store.t('scan').toUpperCase()}</Text>
      </Pressable>
      <Pressable
        onPress={() => store.resetTo('Billing', {})}
        style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 2, minHeight: 56, position: 'relative' }}
      >
        {store.route.name === 'Billing' ? (
          <View style={{
            position: 'absolute', width: 52, height: 40, borderRadius: 12, backgroundColor: COLORS.lime,
            borderWidth: 2.5, borderColor: COLORS.black,
          }} />
        ) : null}
        <Text style={{ fontFamily: F.black, fontSize: 17, color: store.route.name === 'Billing' ? COLORS.black : COLORS.white, zIndex: 1 }}>🛒</Text>
        <Text style={{
          fontFamily: F.bodyBlack, fontSize: 9, letterSpacing: 0.5, zIndex: 1,
          color: store.route.name === 'Billing' ? COLORS.black : COLORS.white,
        }}>{store.t('billing').toUpperCase()}</Text>
        {cartCount > 0 ? (
          <View style={{
            position: 'absolute', top: -2, right: '18%', minWidth: 22, height: 22, borderRadius: 11, zIndex: 2,
            backgroundColor: COLORS.purple, borderWidth: 2, borderColor: COLORS.white,
            alignItems: 'center', justifyContent: 'center', paddingHorizontal: 4,
          }}>
            <Text style={{ fontFamily: F.black, fontSize: 10, color: COLORS.white }}>{cartCount}</Text>
          </View>
        ) : null}
      </Pressable>
      {itemBtn('More', store.t('more').toUpperCase(), '•••')}
    </View>
  );
}

function Toast() {
  const store = useStore();
  const insets = useSafeAreaInsets();
  if (!store.toastMsg) return null;
  return (
    <View
      key={store.toastKey}
      style={{
        position: 'absolute', left: 16, right: 16, bottom: insets.bottom + 96, zIndex: 60,
        backgroundColor: COLORS.black, borderWidth: 3, borderColor: COLORS.lime, borderRadius: 14,
        paddingHorizontal: 14, paddingVertical: 11,
        shadowColor: COLORS.black, shadowOffset: { width: 0, height: 4 }, shadowOpacity: 0.4, shadowRadius: 6, elevation: 8,
      }}
    >
      <Text style={{ fontFamily: F.bodyBlack, fontSize: 13, color: COLORS.lime, textAlign: 'center' }}>{store.toastMsg}</Text>
    </View>
  );
}

function Shell({ fontsReady }: { fontsReady: boolean }) {
  const store = useStore();
  // Android hardware back: close scanner → pop route → exit at root.
  // (Without this, Back exited the app from every screen, losing place.)
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (store.scanner) { store.closeScanner(); return true; }
      if (store.navDepth > 1) { store.goBack(); return true; }
      return false;
    });
    return () => sub.remove();
  }, [store]);
  const [splashDone, setSplashDone] = useState(false);
  const dataReady = fontsReady && store.ready && store.onboardingSeen !== null;
  const handleSplashDone = useCallback(() => setSplashDone(true), []);

  // Animated splash plays first (native splash hides on its mount). It exits
  // on real readiness or at the hard time cap; if data is somehow still
  // loading afterwards, the static composed splash shows (never blank) until
  // the onboarding/app gates below can take over.
  if (!splashDone) {
    return <AnimatedSplash ready={dataReady} onDone={handleSplashDone} />;
  }
  if (!dataReady) {
    return <SplashStatic />;
  }
  if (!store.onboardingSeen) {
    return <OnboardingScreen />;
  }
  // v1.1.3: no PIN gate on launch — the app opens straight to the dashboard.
  // Any PIN stored by older versions is ignored; Owner/Staff is only a view
  // switch inside More / Settings (see store.switchToOwner).

  return (
    <View style={{ flex: 1, backgroundColor: COLORS.bg }}>
      <StatusBar style="dark" />
      <RouteRenderer />
      <BottomNav />
      {store.scanner ? (
        <View style={{ position: 'absolute', inset: 0, zIndex: 50 }}>
          <ScannerScreen />
        </View>
      ) : null}
      <Toast />
    </View>
  );
}

export default function App() {
  const [fontsLoaded, fontError] = useFonts({
    Poppins_700Bold,
    Poppins_800ExtraBold,
    Poppins_900Black,
    Inter_400Regular,
    Inter_700Bold,
    Inter_900Black,
  });
  const fontsReady = fontsLoaded || !!fontError;

  return (
    <SafeAreaProvider>
      <HashmiProvider>
        <Shell fontsReady={fontsReady} />
      </HashmiProvider>
    </SafeAreaProvider>
  );
}
