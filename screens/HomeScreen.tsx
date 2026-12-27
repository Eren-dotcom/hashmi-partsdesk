import React, { useCallback, useState } from 'react';
import { View, Text, StyleSheet, ScrollView, Pressable, RefreshControl } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect, useNavigation } from '@react-navigation/native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { useApp } from '../context/AppContext';
import { colors, gradients, radius, shadows, spacing } from '../lib/theme';
import { formatINR, formatQty, locationLabel } from '../lib/utils';
import { Card, EmptyState, SectionHeader, StatTile, GradientButton, OutlineButton } from '../components/ui';
import { Item, StockMovement } from '../lib/types';

const CAT_ICONS: Record<string, keyof typeof Ionicons.glyphMap> = {
  Engine: 'cog', Brake: 'disc', Suspension: 'git-branch', Steering: 'navigate',
  Electrical: 'flash', Filters: 'funnel', Cooling: 'snow', Transmission: 'settings',
  Clutch: 'radio-button-on', Exhaust: 'cloud', Body: 'car', Lighting: 'bulb',
  'Tyres & Wheels': 'ellipse', Battery: 'battery-charging', AC: 'thermometer',
  Interior: 'bed', Accessories: 'diamond', 'Oils & Fluids': 'water',
};

export default function HomeScreen() {
  const nav = useNavigation<any>();
  const insets = useSafeAreaInsets();
  const { tr, stats, categories, isOwner, refreshStats, refreshAll, setScanContext, repo } = useApp();
  const [lowItems, setLowItems] = useState<Item[]>([]);
  const [movements, setMovements] = useState<Array<StockMovement & { item_name?: string }>>([]);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    const [low, mov] = await Promise.all([repo.getLowStockItems(), repo.getMovements(undefined, 8)]);
    setLowItems(low.slice(0, 5));
    setMovements(mov);
    await refreshStats();
  }, [repo, refreshStats]);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load])
  );

  const onRefresh = async () => {
    setRefreshing(true);
    await refreshAll();
    await load();
    setRefreshing(false);
  };

  const openScan = (mode: 'in' | 'out' | 'bulk' | 'find') => {
    setScanContext({
      mode: mode === 'bulk' ? 'bulk' : mode === 'find' ? 'find' : mode,
      direction: mode === 'out' ? 'OUT' : 'IN',
      title: mode === 'bulk' ? 'Bulk Scan' : mode === 'out' ? 'Stock Out Scan' : mode === 'in' ? 'Stock In Scan' : 'Scan QR / Barcode',
    });
    nav.navigate('ScanModal');
  };

  return (
    <SafeAreaView style={styles.safe} edges={['bottom']}>
      <ScrollView
        contentContainerStyle={[styles.content, { paddingTop: Math.max(insets.top, 12) + 8 }]}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.amber} />}
        showsVerticalScrollIndicator={false}
      >
        {/* Header */}
        <View style={styles.header}>
          <View style={styles.brandRow}>
            <LinearGradient colors={[...gradients.hero]} style={styles.logo}>
              <Text style={styles.logoH}>H</Text>
            </LinearGradient>
            <View>
              <Text style={styles.brand}>Hashmi</Text>
              <Text style={styles.tag}>{tr('tagline')}</Text>
            </View>
          </View>
          <Pressable onPress={() => nav.navigate('LowStock')} hitSlop={8} style={styles.bell}>
            <Ionicons name="notifications-outline" size={20} color={colors.textSecondary} />
          </Pressable>
        </View>

        {/* Hero stock value */}
        <LinearGradient colors={[...gradients.hero]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={[styles.hero, shadows.card]}>
          <Text style={styles.heroLabel}>{tr('totalStockValue')}</Text>
          <Text style={styles.heroValue}>{isOwner ? formatINR(stats.stockValue) : '••••'}</Text>
          <Text style={styles.heroSub}>{tr('acrossParts')}</Text>
        </LinearGradient>

        {/* Stats row */}
        <View style={styles.statsRow}>
          <StatTile label={tr('items')} value={stats.itemCount} onPress={() => nav.navigate('Inventory')} />
          <View style={{ width: 8 }} />
          <StatTile label={tr('inStock')} value={formatQty(stats.totalQty)} color={colors.green} />
          <View style={{ width: 8 }} />
          <StatTile
            label={tr('lowStock')}
            value={stats.lowStock}
            color={stats.lowStock > 0 ? colors.warning : colors.text}
            onPress={() => nav.navigate('LowStock')}
          />
        </View>

        {/* Scan card */}
        <Pressable onPress={() => openScan('find')} style={{ marginTop: 14 }}>
          <Card style={styles.scanCard}>
            <View style={styles.scanIcon}>
              <Ionicons name="qr-code" size={22} color={colors.amber} />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.scanTitle}>{tr('scanQR')}</Text>
              <Text style={styles.scanHint}>{tr('scanHint')}</Text>
            </View>
            <Ionicons name="chevron-forward" size={18} color={colors.textMuted} />
          </Card>
        </Pressable>

        <View style={styles.inoutRow}>
          <OutlineButton title={tr('stockIn')} icon="arrow-down-circle" color={colors.green} onPress={() => openScan('in')} style={{ flex: 1 }} />
          <View style={{ width: 10 }} />
          <OutlineButton title={tr('stockOut')} icon="arrow-up-circle" color={colors.red} onPress={() => openScan('out')} style={{ flex: 1 }} />
        </View>

        {/* Today strip */}
        <View style={styles.todayRow}>
          <MiniStat label={tr('todayIn')} value={formatQty(stats.todayIn)} color={colors.green} />
          <MiniStat label={tr('todayOut')} value={formatQty(stats.todayOut)} color={colors.red} />
          <MiniStat label={tr('todaySales')} value={formatINR(stats.todaySales)} color={colors.amber} />
          {isOwner ? <MiniStat label="Earn" value={formatINR(stats.todayEarning)} color={colors.orange} /> : null}
        </View>

        {isOwner && stats.pendingUdhaar > 0 ? (
          <Pressable onPress={() => nav.navigate('Customers')}>
            <Card style={{ marginTop: 12, borderColor: colors.warning + '55' }}>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                <Text style={{ color: colors.textSecondary, fontWeight: '600' }}>{tr('pendingUdhaar')}</Text>
                <Text style={{ color: colors.warning, fontWeight: '900', fontSize: 18 }}>{formatINR(stats.pendingUdhaar)}</Text>
              </View>
            </Card>
          </Pressable>
        ) : null}

        {isOwner ? (
          <Pressable onPress={() => nav.navigate('Earnings')} style={{ marginTop: 12 }}>
            <LinearGradient colors={['#2A1A08', '#1A1208']} style={styles.earnCard}>
              <View>
                <Text style={{ color: colors.amber, fontWeight: '800' }}>{tr('earnings')}</Text>
                <Text style={{ color: colors.text, fontSize: 22, fontWeight: '900', marginTop: 4 }}>{formatINR(stats.todayEarning)}</Text>
                <Text style={{ color: colors.textMuted, fontSize: 12 }}>Today · tap for full report</Text>
              </View>
              <Ionicons name="trending-up" size={32} color={colors.amber} />
            </LinearGradient>
          </Pressable>
        ) : null}

        {/* Categories */}
        <SectionHeader title={tr('categories')} action={tr('seeAll')} onAction={() => nav.navigate('Categories')} />
        <View style={styles.catGrid}>
          {categories.slice(0, 8).map((c) => (
            <Pressable
              key={c.id}
              style={styles.catItem}
              onPress={() => nav.navigate('Inventory', { categoryId: c.id })}
            >
              <View style={[styles.catIcon, { backgroundColor: c.color + '22' }]}>
                <Ionicons name={(CAT_ICONS[c.name] || (c.icon as any) || 'cube') as any} size={18} color={c.color || colors.amber} />
              </View>
              <Text style={styles.catName} numberOfLines={1}>{c.name}</Text>
            </Pressable>
          ))}
        </View>

        {/* Quick actions */}
        <SectionHeader title={tr('quickActions')} />
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 10 }}>
          {[
            { label: 'Add Item', icon: 'add-circle' as const, go: () => nav.navigate('AddItem') },
            { label: 'New Invoice', icon: 'receipt' as const, go: () => nav.navigate('NewInvoice') },
            { label: 'Bulk Scan', icon: 'layers' as const, go: () => openScan('bulk') },
            { label: 'Customers', icon: 'people' as const, go: () => nav.navigate('Customers') },
            { label: 'PO', icon: 'cart' as const, go: () => nav.navigate('PurchaseOrders') },
            { label: 'Labels', icon: 'pricetag' as const, go: () => nav.navigate('BatchLabels') },
          ].map((a) => (
            <Pressable key={a.label} onPress={a.go} style={styles.qa}>
              <Ionicons name={a.icon} size={20} color={colors.amber} />
              <Text style={styles.qaText}>{a.label}</Text>
            </Pressable>
          ))}
        </ScrollView>

        {/* Low stock */}
        <SectionHeader title={tr('lowStockAlerts')} action={tr('seeAll')} onAction={() => nav.navigate('LowStock')} />
        {lowItems.length === 0 ? (
          <Card><Text style={{ color: colors.textMuted, textAlign: 'center' }}>No low-stock items</Text></Card>
        ) : (
          lowItems.map((it) => (
            <Pressable key={it.id} onPress={() => nav.navigate('ItemDetail', { id: it.id })}>
              <Card style={styles.lowCard}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.itemName}>{it.name}</Text>
                  <Text style={styles.itemMeta}>{it.sku} · {locationLabel(it.rack, it.shelf, it.bin)}</Text>
                </View>
                <Text style={{ color: colors.warning, fontWeight: '900' }}>{formatQty(it.qty)}</Text>
              </Card>
            </Pressable>
          ))
        )}

        {/* Recent movements */}
        <SectionHeader title={tr('recentMovements')} />
        {movements.length === 0 ? (
          <EmptyState
            icon="swap-vertical-outline"
            title={tr('noItemsYet')}
            subtitle={tr('noItemsHint')}
            actionLabel={tr('addFirstPart')}
            onAction={() => nav.navigate('AddItem')}
          />
        ) : (
          movements.map((m) => (
            <Card key={m.id} style={styles.movCard}>
              <View style={[styles.movDot, { backgroundColor: m.direction === 'IN' ? colors.green : colors.red }]} />
              <View style={{ flex: 1 }}>
                <Text style={styles.itemName}>{m.item_name || `Item #${m.item_id}`}</Text>
                <Text style={styles.itemMeta}>{m.reason} · {new Date(m.created_at).toLocaleString('en-IN')}</Text>
              </View>
              <Text style={{ color: m.direction === 'IN' ? colors.green : colors.red, fontWeight: '800' }}>
                {m.direction === 'IN' ? '+' : '-'}{formatQty(m.qty)}
              </Text>
            </Card>
          ))
        )}

        <View style={{ height: 24 }} />
      </ScrollView>
    </SafeAreaView>
  );
}

function MiniStat({ label, value, color }: { label: string; value: string; color: string }) {
  return (
    <View style={styles.mini}>
      <Text style={[styles.miniVal, { color }]} numberOfLines={1}>{value}</Text>
      <Text style={styles.miniLabel} numberOfLines={1}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.bg },
  content: { padding: spacing.lg, paddingBottom: 40 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 16 },
  brandRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  logo: { width: 40, height: 40, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  logoH: { color: '#fff', fontWeight: '900', fontSize: 20 },
  brand: { color: colors.text, fontSize: 20, fontWeight: '900' },
  tag: { color: colors.textMuted, fontSize: 11 },
  bell: { width: 40, height: 40, borderRadius: 20, backgroundColor: colors.card, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: colors.cardBorder },
  hero: { borderRadius: radius.xl, padding: 20, marginBottom: 12 },
  heroLabel: { color: 'rgba(255,255,255,0.85)', fontSize: 11, fontWeight: '800', letterSpacing: 1 },
  heroValue: { color: '#fff', fontSize: 40, fontWeight: '900', marginTop: 6 },
  heroSub: { color: 'rgba(255,255,255,0.8)', fontSize: 12, marginTop: 4 },
  statsRow: { flexDirection: 'row' },
  scanCard: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 14 },
  scanIcon: { width: 44, height: 44, borderRadius: 12, backgroundColor: colors.chipActive, alignItems: 'center', justifyContent: 'center' },
  scanTitle: { color: colors.text, fontWeight: '800', fontSize: 15 },
  scanHint: { color: colors.textMuted, fontSize: 12, marginTop: 2 },
  inoutRow: { flexDirection: 'row', marginTop: 12 },
  todayRow: { flexDirection: 'row', gap: 8, marginTop: 14 },
  mini: { flex: 1, backgroundColor: colors.card, borderRadius: radius.md, padding: 10, borderWidth: 1, borderColor: colors.cardBorder },
  miniVal: { fontWeight: '900', fontSize: 13 },
  miniLabel: { color: colors.textMuted, fontSize: 10, marginTop: 2 },
  earnCard: { borderRadius: radius.lg, padding: 16, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', borderWidth: 1, borderColor: colors.amber + '44' },
  catGrid: { flexDirection: 'row', flexWrap: 'wrap', marginBottom: 8 },
  catItem: { width: '25%', alignItems: 'center', marginBottom: 14 },
  catIcon: { width: 48, height: 48, borderRadius: 14, alignItems: 'center', justifyContent: 'center', marginBottom: 6 },
  catName: { color: colors.textSecondary, fontSize: 11, fontWeight: '600', maxWidth: 70, textAlign: 'center' },
  qa: { backgroundColor: colors.card, borderRadius: radius.md, paddingVertical: 12, paddingHorizontal: 14, borderWidth: 1, borderColor: colors.cardBorder, alignItems: 'center', minWidth: 88, gap: 6 },
  qaText: { color: colors.textSecondary, fontSize: 11, fontWeight: '700' },
  lowCard: { flexDirection: 'row', alignItems: 'center', marginBottom: 8, paddingVertical: 12 },
  itemName: { color: colors.text, fontWeight: '700', fontSize: 14 },
  itemMeta: { color: colors.textMuted, fontSize: 11, marginTop: 2 },
  movCard: { flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 8, paddingVertical: 12 },
  movDot: { width: 10, height: 10, borderRadius: 5 },
});
