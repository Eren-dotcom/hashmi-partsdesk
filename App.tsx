// ── HASHMI · Mechanical & Car Spare Parts Inventory + Billing ─────────────────
// Splash: approved H-gear logo + HASHMI wordmark on deep black, lime bar tied
// to REAL boot stages (store.bootStage), rotating tips, honest error + retry.
// After unlock:
// Home / Inventory / SCAN / Billing / More floating pill nav.

import { useCallback, useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Animated, BackHandler, Image, Pressable, Text, View } from 'react-native';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { useFonts } from 'expo-font';
import { Inter_400Regular, Inter_700Bold, Inter_900Black } from '@expo-google-fonts/inter';
import { Poppins_700Bold, Poppins_800ExtraBold, Poppins_900Black } from '@expo-google-fonts/poppins';
import { PlusJakartaSans_700Bold, PlusJakartaSans_800ExtraBold } from '@expo-google-fonts/plus-jakarta-sans';
import { HashmiProvider, useStore } from './src/store';
import { F, HASHMI_LOGO, NBButton, Sticker } from './src/components';
import { BOOT_STAGE_LABELS, SPLASH_TIPS, nextSplashTip, type BootStage } from './src/boot';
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
import { CatalogueScreen } from './src/screens/Catalogue';
import { CatalogueDetailScreen } from './src/screens/CatalogueDetail';
import { PhotoSearchScreen } from './src/screens/PhotoSearch';
import { GarageScreen } from './src/screens/Garage';
import { DailyClosingScreen } from './src/screens/DailyClosing';
import { DeadStockScreen } from './src/screens/DeadStock';
import { BulkImportScreen } from './src/screens/BulkImport';
import { MovementsScreen } from './src/screens/Movements';
import { EarningsScreen } from './src/screens/Earnings';
import { StaffScreen } from './src/screens/Staff';
import { SettingsScreen } from './src/screens/Settings';
import { MoreScreen } from './src/screens/More';
import { getItemByCode } from './src/db';

SplashScreen.preventAutoHideAsync().catch(() => undefined);

const SPLASH_MIN_MS = 1400;
const SPLASH_MIN_REDUCE_MS = 1200;
const SPLASH_HARD_CAP_MS = 1650;
const SPLASH_EXIT_MS = 250;
const SPLASH_TIP_MS = 2600;
const APP_VERSION_LABEL = `v${Constants.expoConfig?.version ?? '1.2.1'} · Made for Auto Pros`;
const SPLASH_FEATURES = ['▣ Genuine Parts', '◎ Smart Scan', '▤ Live Stock', '⚡ Fast Delivery'];

function SplashHalftoneCorners() {
  return (
    <>
      <View pointerEvents="none" style={{ position: 'absolute', top: 0, right: 0 }}>
        <Halftone width={180} height={150} spacing={14} maxR={4.6} opacity={0.4} color={COLORS.lime} />
      </View>
      <View pointerEvents="none" style={{ position: 'absolute', bottom: 0, left: 0, opacity: 0.45 }}>
        <Halftone width={150} height={120} spacing={14} maxR={4} opacity={0.5} color={COLORS.lime} />
      </View>
    </>
  );
}

/** Approved H-gear logo (exact asset — never redrawn), soft lime glow. */
function SplashLogo({ size }: { size: number }) {
  return (
    <Image
      source={HASHMI_LOGO}
      style={{
        width: size, height: size, borderRadius: size * 0.2,
        shadowColor: COLORS.lime, shadowOffset: { width: 0, height: 0 }, shadowOpacity: 0.5, shadowRadius: 22, elevation: 8,
      }}
      resizeMode="contain"
      accessibilityLabel="Hashmi logo"
    />
  );
}

/** Exact tagline — "Sorted" highlighted in lime + underlined, per reference. */
function SplashTagline() {
  return (
    <Text style={{ fontFamily: F.bodyBold, fontSize: 14, letterSpacing: 0.4, color: COLORS.white, marginTop: 6, textAlign: 'center' }}>
      Stock • Scan • Sell •{' '}
      <Text style={{ fontFamily: F.bodyBlack, color: COLORS.lime, textDecorationLine: 'underline' }}>Sorted</Text>
    </Text>
  );
}

function SplashBar({ progress }: { progress: Animated.AnimatedInterpolation<string> }) {
  return (
    <View style={{
      width: 264, height: 12, borderRadius: 999, backgroundColor: COLORS.splashTrack, marginTop: 26, overflow: 'hidden',
      shadowColor: COLORS.lime, shadowOffset: { width: 0, height: 0 }, shadowOpacity: 0.45, shadowRadius: 10, elevation: 4,
    }}>
      <Animated.View style={{ height: '100%', width: progress, backgroundColor: COLORS.lime, borderRadius: 999 }} />
    </View>
  );
}

function SplashProgressRow({ label, pct }: { label: string; pct: number }) {
  return (
    <View style={{ width: 264, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10, marginTop: 8 }}>
      <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.75} style={{ fontFamily: F.bodyBold, fontSize: 11, color: COLORS.splashMuted, flexShrink: 1 }}>{label}</Text>
      <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.lime }}>{pct}%</Text>
    </View>
  );
}

function SplashFeatureRow() {
  return (
    <View style={{ flexDirection: 'row', width: 264, justifyContent: 'space-between', gap: 6, marginTop: 24 }}>
      {SPLASH_FEATURES.map((f) => (
        <Text key={f} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.7}
          style={{ fontFamily: F.bodyBold, fontSize: 10, color: COLORS.splashMuted, flexShrink: 1 }}>{f}</Text>
      ))}
    </View>
  );
}

function SplashFooter({ insetsBottom }: { insetsBottom: number }) {
  return (
    <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.7}
      style={{ position: 'absolute', bottom: insetsBottom + 12, left: 16, right: 16, textAlign: 'center', fontFamily: F.bodyBold, fontSize: 11, color: COLORS.white, opacity: 0.6 }}>
      {APP_VERSION_LABEL}
    </Text>
  );
}

/** Static composed splash — shown after the animated splash hands off while
 *  real data is still loading (bar still reflects the true boot stage), and
 *  as the full Reduce-Motion composition. */
function SplashStatic({ bootProgress, bootStage }: { bootProgress: number; bootStage: BootStage }) {
  const insets = useSafeAreaInsets();
  const anim = useRef(new Animated.Value(bootProgress)).current;
  useEffect(() => {
    Animated.timing(anim, { toValue: bootProgress, duration: 420, useNativeDriver: false }).start();
  }, [bootProgress, anim]);
  const width = anim.interpolate({ inputRange: [0, 1], outputRange: ['2%', '100%'] });
  return (
    <View style={{ flex: 1, backgroundColor: COLORS.splashBg, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 30 }}>
      <StatusBar style="light" />
      <SplashHalftoneCorners />
      <SplashLogo size={118} />
      <Text style={{ fontFamily: F.black, fontSize: 44, color: COLORS.white, letterSpacing: 2, marginTop: 18 }}>HASHMI</Text>
      <SplashTagline />
      <SplashBar progress={width} />
      <SplashProgressRow label={BOOT_STAGE_LABELS[bootStage]} pct={Math.round(bootProgress * 100)} />
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 16, height: 26 }}>
        <Sticker text="TIP" variant="purple" />
        <Text style={{ fontFamily: F.bodyBold, fontSize: 13, color: COLORS.white }}>{SPLASH_TIPS[0]}</Text>
      </View>
      <SplashFeatureRow />
      <SplashFooter insetsBottom={insets.bottom} />
    </View>
  );
}

/** Honest boot-failure state: real error shown, Retry re-runs startup,
 *  Continue-anyway opens with safe defaults (explicit user choice). */
function SplashError({ message, onRetry, onContinue }: { message: string; onRetry: () => void; onContinue: () => void }) {
  const insets = useSafeAreaInsets();
  return (
    <View style={{ flex: 1, backgroundColor: COLORS.splashBg, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 30 }}>
      <StatusBar style="light" />
      <SplashHalftoneCorners />
      <SplashLogo size={92} />
      <Text style={{ fontFamily: F.black, fontSize: 22, color: COLORS.white, textAlign: 'center', marginTop: 22, lineHeight: 28 }}>
        Couldn’t open your shop data
      </Text>
      <Text numberOfLines={4} style={{ fontFamily: F.body, fontSize: 13, color: COLORS.splashMuted, textAlign: 'center', marginTop: 8, lineHeight: 19 }}>
        {message}
      </Text>
      <NBButton title="Try again" variant="lime" onPress={onRetry} style={{ width: 248, marginTop: 22 }} />
      <NBButton title="Continue anyway" variant="outline" onPress={onContinue} style={{ width: 248, marginTop: 10 }} />
      <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.splashMuted, textAlign: 'center', marginTop: 14, lineHeight: 16 }}>
        Your data is not deleted — this usually means the device database could not be read.
      </Text>
      <SplashFooter insetsBottom={insets.bottom} />
    </View>
  );
}

/**
 * Animated splash (≤ ~1.9s worst case incl. exit):
 *  logo fades/scales in, HASHMI letters stagger, tagline rises;
 *  bar eases toward the REAL boot stage (store.bootStage) and only hits
 *  100% when the store reports ready — exit at max(ready, min-display)
 *  or the hard cap, so it never fake-hangs or blocks longer than needed.
 *  One of stock/scan/billing/khata tips rotates every 2.6s.
 * Reduce Motion: fully static composed frame, bar set without animation.
 */
function AnimatedSplash({ ready, bootProgress, bootStage, onDone }: {
  ready: boolean; bootProgress: number; bootStage: BootStage; onDone: () => void;
}) {
  const insets = useSafeAreaInsets();
  const [reduce, setReduce] = useState<boolean | null>(null);
  const [tipIndex, setTipIndex] = useState(0);
  const [pct, setPct] = useState(2);

  const rootOpacity = useRef(new Animated.Value(1)).current;
  const rootScale = useRef(new Animated.Value(1)).current;
  const logoAnim = useRef(new Animated.Value(0)).current;
  const tagAnim = useRef(new Animated.Value(0)).current;
  const barAnim = useRef(new Animated.Value(0.02)).current;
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

  // Hide the native splash immediately: the first animated frame (deep-black
  // bg + centered approved logo) closely matches the native splash config.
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
      logoAnim.setValue(1); tagAnim.setValue(1); tipAnim.setValue(1);
      lettersRef.current.forEach((v) => v.setValue(1));
      return;
    }
    Animated.spring(logoAnim, { toValue: 1, friction: 5, tension: 100, useNativeDriver: true }).start();
    lettersRef.current.forEach((v, i) => {
      Animated.spring(v, { toValue: 1, friction: 6, tension: 160, delay: 120 + i * 70, useNativeDriver: true }).start();
    });
    Animated.timing(tagAnim, { toValue: 1, duration: 350, delay: 500, useNativeDriver: true }).start();
  }, [reduce, logoAnim, tagAnim, tipAnim]);

  // Bar follows the REAL boot stage; 100% only on genuine readiness.
  useEffect(() => {
    if (reduce === null) return;
    Animated.timing(barAnim, {
      toValue: ready ? 1 : bootProgress,
      duration: reduce ? 0 : 450,
      useNativeDriver: false,
    }).start();
  }, [bootProgress, ready, reduce, barAnim]);

  // Percent label mirrors the animated bar (state updates only on change).
  useEffect(() => {
    const id = barAnim.addListener(({ value }) => {
      const p = Math.round(value * 100);
      setPct((prev) => (prev === p ? prev : p));
    });
    return () => { barAnim.removeListener(id); };
  }, [barAnim]);

  // Rotating helpful tips (stock / scan / billing / khata).
  useEffect(() => {
    if (reduce !== false) return;
    const id = setInterval(() => { if (!exitingRef.current) setTipIndex((i) => nextSplashTip(i)); }, SPLASH_TIP_MS);
    return () => clearInterval(id);
  }, [reduce]);

  useEffect(() => {
    if (reduce !== false) return;
    tipAnim.setValue(0);
    Animated.timing(tipAnim, { toValue: 1, duration: 220, useNativeDriver: true }).start();
  }, [tipIndex, tipAnim, reduce]);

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
          anims.push(Animated.timing(rootScale, { toValue: 0.98, duration: SPLASH_EXIT_MS, useNativeDriver: true }));
        }
        Animated.parallel(anims).start(() => onDone());
      }
    }, 70);
    return () => clearInterval(id);
  }, [barAnim, rootOpacity, rootScale, onDone]);

  const barWidth = barAnim.interpolate({ inputRange: [0, 1], outputRange: ['2%', '100%'] });

  return (
    <View style={{ flex: 1, backgroundColor: COLORS.splashBg }}>
      <StatusBar style="light" />
      <SplashHalftoneCorners />
      <Animated.View style={{
        flex: 1, opacity: rootOpacity, transform: [{ scale: rootScale }],
        alignItems: 'center', justifyContent: 'center', paddingHorizontal: 30,
      }}>
        <Animated.View style={{
          opacity: logoAnim,
          transform: [{ scale: logoAnim.interpolate({ inputRange: [0, 1], outputRange: [0.86, 1] }) }],
        }}>
          <SplashLogo size={132} />
        </Animated.View>
        <View style={{ flexDirection: 'row', marginTop: 20 }}>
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
                <Text style={{ fontFamily: F.black, fontSize: 46, color: COLORS.white, letterSpacing: 2 }}>{ch}</Text>
              </Animated.View>
            );
          })}
        </View>
        <Animated.View style={{
          opacity: tagAnim,
          transform: [{ translateY: tagAnim.interpolate({ inputRange: [0, 1], outputRange: [10, 0] }) }],
        }}>
          <SplashTagline />
        </Animated.View>
        <SplashBar progress={barWidth} />
        <SplashProgressRow label={BOOT_STAGE_LABELS[bootStage]} pct={ready ? 100 : pct} />
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 16, height: 26 }}>
          <Sticker text="TIP" variant="purple" />
          <Animated.View style={{ opacity: tipAnim }}>
            <Text style={{ fontFamily: F.bodyBold, fontSize: 13, color: COLORS.white }}>{SPLASH_TIPS[tipIndex]}</Text>
          </Animated.View>
        </View>
        <SplashFeatureRow />
      </Animated.View>
      <SplashFooter insetsBottom={insets.bottom} />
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
    case 'Catalogue': return <CatalogueScreen params={params} />;
    case 'CatalogueDetail': return <CatalogueDetailScreen params={params} />
    case 'PhotoSearch': return <PhotoSearchScreen />
    case 'Garage': return <GarageScreen />
    case 'DailyClosing': return <DailyClosingScreen />
    case 'DeadStock': return <DeadStockScreen />;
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
        accessibilityRole="tab"
        accessibilityState={{ selected: active }}
        accessibilityLabel={label}
        style={({ pressed }) => ({ flex: 1, minWidth: 0, alignItems: 'center', justifyContent: 'center', gap: 2, minHeight: 54, position: 'relative', paddingHorizontal: 1, opacity: pressed ? 0.7 : 1 })}
      >
        {active ? (
          <View style={{
            position: 'absolute', width: 46, height: 40, borderRadius: 999, backgroundColor: COLORS.lime,
          }} />
        ) : null}
        <Text numberOfLines={1} style={{ fontFamily: F.black, fontSize: 16, color: active ? COLORS.black : COLORS.white, zIndex: 1 }}>{icon}</Text>
        <Text adjustsFontSizeToFit minimumFontScale={0.55} numberOfLines={1} style={{
          fontFamily: F.bodyBlack, fontSize: 8.5, letterSpacing: 0.3, zIndex: 1, flexShrink: 1, textAlign: 'center',
          color: active ? COLORS.black : COLORS.white,
        }}>{label}</Text>
      </Pressable>
    );
  };

  return (
    <View style={{
      position: 'absolute', left: 12, right: 12, bottom: insets.bottom + 10,
      backgroundColor: COLORS.black, borderWidth: 1.5, borderColor: COLORS.black, borderRadius: 999,
      flexDirection: 'row', alignItems: 'center', paddingHorizontal: 6, paddingVertical: 6,
      shadowColor: COLORS.black, shadowOffset: { width: 0, height: 5 }, shadowOpacity: 0.35, shadowRadius: 8, elevation: 8,
      zIndex: 20,
    }}>
      {itemBtn('Home', store.t('home').toUpperCase(), '⌂')}
      {itemBtn('Inventory', store.t('inventory').toUpperCase(), '▤')}
      <Pressable
        onPress={globalScan}
        android_ripple={{ color: 'rgba(10,10,10,0.25)', borderless: true }}
        accessibilityRole="button"
        accessibilityLabel="Scan part"
        style={({ pressed }) => ({
          width: 56, height: 56, borderRadius: 28, marginHorizontal: 2, marginTop: -20, flexShrink: 0,
          backgroundColor: COLORS.lime, borderWidth: 3, borderColor: COLORS.black,
          alignItems: 'center', justifyContent: 'center',
          transform: [{ scale: pressed ? 0.94 : 1 }],
          shadowColor: COLORS.purple, shadowOffset: { width: 3, height: 4 }, shadowOpacity: 1, shadowRadius: 0, elevation: 6,
        })}
      >
        <Text style={{ fontFamily: F.black, fontSize: 10, color: COLORS.black }}>◎</Text>
        <Text style={{ fontFamily: F.black, fontSize: 12, color: COLORS.black }}>{store.t('scan').toUpperCase()}</Text>
      </Pressable>
      <Pressable
        onPress={() => store.resetTo('Billing', {})}
        accessibilityRole="tab"
        accessibilityState={{ selected: store.route.name === 'Billing' }}
        accessibilityLabel={store.t('billing')}
        style={({ pressed }) => ({ flex: 1, minWidth: 0, alignItems: 'center', justifyContent: 'center', gap: 2, minHeight: 54, position: 'relative', paddingHorizontal: 1, opacity: pressed ? 0.7 : 1 })}
      >
        {store.route.name === 'Billing' ? (
          <View style={{
            position: 'absolute', width: 46, height: 40, borderRadius: 999, backgroundColor: COLORS.lime,
          }} />
        ) : null}
        <Text numberOfLines={1} style={{ fontFamily: F.black, fontSize: 16, color: store.route.name === 'Billing' ? COLORS.black : COLORS.white, zIndex: 1 }}>🛒</Text>
        <Text adjustsFontSizeToFit minimumFontScale={0.55} numberOfLines={1} style={{
          fontFamily: F.bodyBlack, fontSize: 8.5, letterSpacing: 0.3, zIndex: 1, flexShrink: 1, textAlign: 'center',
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
      {itemBtn('Catalogue', store.t('catalogue').toUpperCase(), '📚')}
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
    return <AnimatedSplash ready={dataReady} bootProgress={store.bootProgress} bootStage={store.bootStage} onDone={handleSplashDone} />;
  }
  if (store.bootError && !store.ready) {
    return (
      <SplashError
        message={store.bootError}
        onRetry={store.retryBoot}
        onContinue={store.continueAfterBootError}
      />
    );
  }
  if (!dataReady) {
    return <SplashStatic bootProgress={store.bootProgress} bootStage={store.bootStage} />;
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
    PlusJakartaSans_700Bold,
    PlusJakartaSans_800ExtraBold,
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
