// (1) Bento dashboard + (2) brand-wise home section. All numbers live from DB.

import { useCallback, useEffect, useState } from 'react';
import { Pressable, RefreshControl, ScrollView, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { F, HLogo, ItemPhoto, NBButton, NBCard, Skeleton, Sticker, StatTile, SyncBadge } from '../components';
import { BRAND_ACCENTS, COLORS } from '../constants';
import { useStore } from '../store';
import {
  adjustStock,
  countCatalog,
  countSeedCatalog,
  getBrandCounts,
  getDashboardStats,
  getItemByCode,
  type DashboardStats,
} from '../db';
import { inr, num, timeFmt } from '../format';
import { BrandMark, CategoryArt, Halftone } from '../art';
import { Item } from '../types';

export function DashboardScreen() {
  const store = useStore();
  const insets = useSafeAreaInsets();
  const [stats, setStats] = useState<DashboardStats | null>(null);
  const [brands, setBrands] = useState<Array<{ name: string; count: number }>>([]);
  const [showAllBrands, setShowAllBrands] = useState(false);
  const [search, setSearch] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [catalogCount, setCatalogCount] = useState<number | null>(null);
  const [seedCount, setSeedCount] = useState<number | null>(null);

  const load = useCallback(async () => {
    try {
      const [s, b, cc, sc] = await Promise.all([getDashboardStats(), getBrandCounts(), countCatalog().catch(() => 0), countSeedCatalog().catch(() => 0)]);
      setStats(s);
      setBrands(b);
      setCatalogCount(cc);
      setSeedCount(sc);
    } catch (e:any) {
      store.toast(`Could not load dashboard — ${e?.message || 'pull to retry'}`);
    }
  }, [store]);

  useEffect(() => { void load(); }, [load, store.version]);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await load();
      store.bump();
    } finally {
      setRefreshing(false);
    }
  }, [load, store]);

  const openScanStock = useCallback((direction: 'IN' | 'OUT') => {
    store.openScanner({
      title: direction === 'IN' ? 'Scan · Stock IN' : 'Scan · Stock OUT',
      mode: 'single',
      defaultDirection: direction,
      onCode: async (code, qty, dir) => {
        const item = await getItemByCode(code);
        if (!item) {
          store.closeScanner();
          store.navigate('CodeLookup', { code });
          store.toast('Unknown code — fetching real details…');
          return;
        }
        const delta = dir === 'IN' ? qty : -qty;
        try {
          await adjustStock(item.id, delta, dir === 'IN' ? 'STOCK_IN' : 'STOCK_OUT', 'scan', item.id, `Scanned ${code}`, store.user?.name || 'Owner');
          store.bump();
          store.toast(`${item.name}: stock ${dir} ×${qty} done`);
        } catch (e:any) {
          store.toast(e?.message || 'Stock update failed');
          throw e;
        }
      },
    });
  }, [store]);

  const badgeState = store.syncStatus.state === 'syncing' ? 'syncing'
    : store.syncStatus.state === 'synced' ? 'synced'
    : store.syncStatus.state === 'offline' ? 'offline'
    : store.syncStatus.state === 'error' ? 'error'
    : store.syncStatus.state === 'auth-required' ? 'auth-required'
    : store.syncStatus.state === 'not-configured' ? 'not-configured'
    : 'pending';

  const ownerName = store.settings?.shopName || (store.settings?.ownerName && !store.settings.ownerName.includes('@') ? store.settings.ownerName : 'Hashmi');
  const visibleBrands = showAllBrands ? brands : brands.slice(0, 8);
  const greetingHour = new Date().getHours();
  const greetingWord = greetingHour < 12 ? 'Good morning' : greetingHour < 17 ? 'Good afternoon' : 'Good evening';

  return (
    <ScrollView keyboardShouldPersistTaps="handled"
      style={{ flex: 1, backgroundColor: COLORS.bg }}
      contentContainerStyle={{ paddingTop: insets.top + 6, paddingBottom: 120 }}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void onRefresh()} colors={[COLORS.black]} tintColor={COLORS.black} progressBackgroundColor={COLORS.lime} />}
    >
      {/* Halftone hero backdrop (tasteful, behind header only) */}
      <View pointerEvents="none" style={{ position: 'absolute', top: 0, right: 0 }}>
        <Halftone width={205} height={185} spacing={15} maxR={4.4} opacity={0.5} />
      </View>
      {/* Header */}
      <View style={{ paddingHorizontal: 16 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
          <HLogo size={44} />
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={{ fontFamily: F.black, fontSize: 21, color: COLORS.black }} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.7}>Hey, {ownerName}! 👋</Text>
            <Text style={{ fontFamily: F.bodyBold, fontSize: 12, color: COLORS.muted }} numberOfLines={1}>{badgeState === 'not-configured' || badgeState === 'auth-required' ? 'Local only — tap the badge to connect backup' : `${greetingWord} — let's move parts.`}</Text>
          </View>
        </View>

        <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: 10, gap: 8 }}>
          <SyncBadge
            state={badgeState}
            pending={store.syncStatus.pending}
            onPress={() => {
              if (badgeState === 'not-configured' || badgeState === 'auth-required') { store.navigate('Settings', {}); return; }
              void (async () => {
                const report = await store.runSync(false, true);
                store.toast(report?.message || 'Sync checked');
                await store.refreshSyncStatus();
              })();
            }}
          />
          {store.syncStatus.lastSyncAt ? (
            <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>
              last sync {timeFmt(store.syncStatus.lastSyncAt)}
            </Text>
          ) : (
            <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>
              {store.syncStatus.pending > 0 ? `${store.syncStatus.pending} change(s) waiting on this phone` : 'working offline-ready'}
            </Text>
          )}
        </View>

        {/* Offline catalogue setup banner (first launch extraction / problems) */}
      {store.catalogueStatus.stage === 'extracting' || store.catalogueStatus.stage === 'validating' ? (
        <View style={{ paddingHorizontal: 16, marginTop: 12 }}>
          <View style={{ borderWidth: 3, borderColor: COLORS.black, borderRadius: 14, backgroundColor: COLORS.white, padding: 12, gap: 6 }}>
            <Text style={{ fontFamily: F.bodyBlack, fontSize: 13, color: COLORS.black }}>
              📚 Preparing offline catalogue… {Math.round(store.catalogueStatus.progress * 100)}%
            </Text>
            <View style={{ height: 16, borderWidth: 2.5, borderColor: COLORS.black, borderRadius: 9, backgroundColor: COLORS.bg, overflow: 'hidden' }}>
              <View style={{ height: '100%', width: `${Math.round(store.catalogueStatus.progress * 100)}%`, backgroundColor: COLORS.lime }} />
            </View>
            <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>One-time setup — the full parts catalogue will then work offline. Keep using the app meanwhile.</Text>
          </View>
        </View>
      ) : store.catalogueStatus.stage === 'invalid' || store.catalogueStatus.stage === 'error' ? (
        <View style={{ paddingHorizontal: 16, marginTop: 12 }}>
          <Pressable onPress={() => store.navigate('Settings', {})} style={{ borderWidth: 3, borderColor: COLORS.black, borderRadius: 14, backgroundColor: COLORS.red, padding: 12 }}>
            <Text style={{ fontFamily: F.bodyBlack, fontSize: 13, color: COLORS.white }}>📚 Offline catalogue unavailable — tap for details</Text>
            <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.white }}>
              {(store.catalogueStatus.error || 'Catalogue file missing/invalid.').slice(0, 140)}
            </Text>
          </Pressable>
        </View>
      ) : null}

      {/* Search */}
        <View style={{ flexDirection: 'row', gap: 8, marginTop: 12 }}>
          <View style={{ flex: 1 }}>
            <SearchInline value={search} onChange={setSearch} onSubmit={() => store.navigate('Inventory', { query: search })} />
          </View>
          <NBButton
            title="SCAN" icon="◎" variant="black" small
            onPress={() => openScanStock('IN')}
            style={{ width: 86, height: 54, flexShrink: 0 }}
            textStyle={{ fontSize: 11 }}
            accessibilityLabel="Scan part to stock in"
          />
        </View>
      </View>

      {/* Bento tiles */}
      {!stats ? (
        <View style={{ paddingHorizontal: 16, marginTop: 14, gap: 10 }}>
          <Skeleton height={104} />
          <Skeleton height={104} />
          <Skeleton height={150} />
        </View>
      ) : null}
      {stats ? (
        <View style={{ paddingHorizontal: 16, marginTop: 14, gap: 10 }}>
          <View style={{ flexDirection: 'row', gap: 10 }}>
            <StatTile
              label="Total Stock" value={num(stats.partCount)} sub={`${num(stats.totalUnits)} pcs in store`}
              bg={COLORS.lime} fg={COLORS.black} sticker={stats.partCount ? '★ LIVE' : undefined}
              onPress={() => store.navigate('Inventory', {})}
            />
            <StatTile
              label="Today's Sale" value={inr(stats.todaySales)} sub={`${stats.todayOrders} orders today`}
              bg={COLORS.purple} fg={COLORS.white}
              sticker={stats.todayOrders > 0 ? `${num(stats.todayOrders)} BILLS` : undefined}
              onPress={() => store.navigate('Invoices', {})}
            />
          </View>
          <View style={{ flexDirection: 'row', gap: 10 }}>
            <StatTile
              label="Low Stock" value={num(stats.lowCount)} sub={stats.outCount > 0 ? `${stats.outCount} out of stock` : 'items need restock →'}
              bg={COLORS.white} fg={COLORS.black}
              sticker={stats.outCount > 0 ? `${num(stats.outCount)} OUT` : stats.lowCount > 0 ? `${num(stats.lowCount)} LOW` : undefined}
              onPress={() => store.navigate('LowStock', {})}
            />
            <StatTile
              label="This Week" value={inr(stats.weekSales)} sub="sales growth · 7 days"
              bg={COLORS.black} fg={COLORS.lime}
              onPress={() => (store.isOwner ? store.navigate('Earnings', {}) : store.toast('Earnings are owner-only'))}
            />
          </View>
          <View style={{ flexDirection: 'row', gap: 10 }}>
            <StatTile
              label="Total Udhaar Due" value={inr(stats.totalUdhaar)} sub={`${stats.dueCustomers} customer(s) in khata`}
              bg={COLORS.white} fg={COLORS.black}
              sticker={stats.dueCustomers > 0 ? `${num(stats.dueCustomers)} DUE` : undefined}
              onPress={() => store.navigate('Khata', {})}
            />
            <StatTile
              label="Stock Value (cost)" value={inr(stats.inventoryValue)} sub="at purchase price"
              bg={COLORS.lime} fg={COLORS.black}
              onPress={() => store.navigate('Inventory', {})}
            />
          </View>
        </View>
      ) : (
        <View style={{ padding: 16, gap: 10 }}><Skeleton height={104} /><Skeleton height={104} /></View>
      )}

      {/* Catalog knowledge card — live counts, tap to open */}
      <View style={{ paddingHorizontal: 16, marginTop: 12 }}>
        <Pressable
          onPress={() => store.navigate('Catalog', {})}
          style={{
            flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: COLORS.white,
            borderWidth: 3, borderColor: COLORS.black, borderRadius: 16, padding: 12,
            shadowColor: COLORS.black, shadowOffset: { width: 3, height: 3 }, shadowOpacity: 1, shadowRadius: 0, elevation: 2,
          }}
        >
          <Text style={{ fontSize: 22 }}>📚</Text>
          <View style={{ flex: 1 }}>
            <Text style={{ fontFamily: F.black, fontSize: 15, color: COLORS.black }}>Catalog: {catalogCount !== null ? `${num(catalogCount)} parts` : '…'}</Text>
            <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>
              offline knowledge{seedCount ? ` · ${num(seedCount)} starter parts` : ''} — searchable offline
            </Text>
          </View>
          <Text style={{ fontFamily: F.bodyBlack, fontSize: 15, color: COLORS.purple }}>Open →</Text>
        </Pressable>
      </View>

      {/* Quick actions */}
      <View style={{ paddingHorizontal: 16, marginTop: 16 }}>
        <Text style={{ fontFamily: F.black, fontSize: 16, color: COLORS.black, marginBottom: 8 }}>Quick actions</Text>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          <QuickAction label="＋ Add Part" onPress={() => store.navigate('AddPart', {})} bg={COLORS.lime} />
          <QuickAction label="◎ Scan · Stock IN" onPress={() => openScanStock('IN')} bg={COLORS.black} fg={COLORS.white} />
          <QuickAction label="▲ Stock OUT" onPress={() => openScanStock('OUT')} bg={COLORS.white} />
          <QuickAction label="⚡ Fast Bill" onPress={() => store.resetTo('Billing', {})} bg={COLORS.purple} fg={COLORS.white} />
          <QuickAction label="▤ Bulk Scan" onPress={() => store.navigate('BulkScan', {})} bg={COLORS.white} />
          <QuickAction label="🔗 Import link" onPress={() => store.navigate('LinkImport', {})} bg={COLORS.white} />
          <QuickAction label="▦ Catalog" onPress={() => store.navigate('Catalog', {})} bg={COLORS.white} />
          <QuickAction label="📷 Photo search" onPress={() => store.navigate('PhotoSearch', {})} bg={COLORS.white} />
          <QuickAction label="🚗 My garage" onPress={() => store.navigate('Garage', {})} bg={COLORS.white} />
          <QuickAction label="₹ Udhaar" onPress={() => store.navigate('Khata', {})} bg={COLORS.white} />
        </View>
      </View>

      {/* Empty shop state */}
      {stats && stats.partCount === 0 ? (
        <View style={{ paddingHorizontal: 16, marginTop: 16 }}>
          <NBCard style={{ backgroundColor: COLORS.white, alignItems: 'center', gap: 8 }}>
            <Sticker text="SHOP EMPTY" variant="purple" />
            <Text style={{ fontFamily: F.black, fontSize: 20, color: COLORS.black, textAlign: 'center' }}>Nothing here yet — and that&apos;s honest.</Text>
            <Text style={{ fontFamily: F.body, fontSize: 13, color: COLORS.muted, textAlign: 'center' }}>
              0 parts · ₹0 sales · ₹0 udhaar. Add your first part by scanning its barcode or typing the details. No demo data, ever.
            </Text>
            <NBButton title="＋ Add your first part" onPress={() => store.navigate('AddPart', {})} style={{ alignSelf: 'stretch', marginTop: 4 }} />
            <NBButton title="Scan a code to begin" variant="black" onPress={() => openScanStock('IN')} style={{ alignSelf: 'stretch' }} />
          </NBCard>
        </View>
      ) : null}

      {/* Categories */}
      <View style={{ marginTop: 18 }}>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 16 }}>
          <Text style={{ fontFamily: F.black, fontSize: 16, color: COLORS.black }}>CATEGORIES</Text>
          <Pressable onPress={() => store.navigate('Inventory', {})}>
            <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.purple }}>See all →</Text>
          </Pressable>
        </View>
        <ScrollView keyboardShouldPersistTaps="handled" horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ paddingHorizontal: 16, gap: 10, marginTop: 10 }}>
          {(stats?.categoryCounts || []).map((c, idx) => (
            <Pressable
              key={c.name}
              onPress={() => store.navigate('Inventory', { category: c.name })}
              style={{
                width: 92, height: 92, borderRadius: 16, borderWidth: 3, borderColor: COLORS.black,
                backgroundColor: idx % 2 === 0 ? COLORS.lime : COLORS.purple,
                alignItems: 'center', justifyContent: 'center', padding: 8, gap: 4,
                shadowColor: COLORS.black, shadowOffset: { width: 3, height: 3 }, shadowOpacity: 1, shadowRadius: 0, elevation: 2,
              }}
            >
              <CategoryArt category={c.name} size={36} />
              <Text style={{ fontFamily: F.black, fontSize: 10, color: idx % 2 === 0 ? COLORS.black : COLORS.white, textAlign: 'center' }} numberOfLines={2}>
                {c.name.toUpperCase()}
              </Text>
              <Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: idx % 2 === 0 ? COLORS.black : COLORS.white }}>
                {c.count} parts
              </Text>
            </Pressable>
          ))}
        </ScrollView>
      </View>

      {/* Brands */}
      <View style={{ paddingHorizontal: 16, marginTop: 18 }}>
        <Text style={{ fontFamily: F.black, fontSize: 16, color: COLORS.black }}>Find parts by brand →</Text>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginTop: 10 }}>
          {visibleBrands.map((b, idx) => (
            <Pressable
              key={b.name}
              onPress={() => store.navigate('Inventory', { brand: b.name })}
              style={{
                width: '48%', borderWidth: 3, borderColor: COLORS.black, borderRadius: 14,
                backgroundColor: COLORS.white, padding: 12, minHeight: 78,
                shadowColor: COLORS.black, shadowOffset: { width: 3, height: 3 }, shadowOpacity: 1, shadowRadius: 0, elevation: 2,
              }}
            >
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 9 }}>
                <BrandMark name={b.name} size={34} />
                <Text style={{ flex: 1, minWidth: 0, fontFamily: F.black, fontSize: 13, color: BRAND_ACCENTS[b.name] || COLORS.black }} numberOfLines={2} adjustsFontSizeToFit minimumFontScale={0.65}>
                  {b.name.toUpperCase()}
                </Text>
              </View>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 8 }}>
                <Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.muted }}>{b.count} PARTS</Text>
                <View style={{
                  width: 26, height: 26, borderRadius: 8, borderWidth: 2.5, borderColor: COLORS.black,
                  backgroundColor: idx % 2 === 0 ? COLORS.lime : COLORS.purple, alignItems: 'center', justifyContent: 'center',
                }}>
                  <Text style={{ fontFamily: F.black, fontSize: 13, color: idx % 2 === 0 ? COLORS.black : COLORS.white }}>→</Text>
                </View>
              </View>
            </Pressable>
          ))}
          <Pressable
            onPress={() => setShowAllBrands((v) => !v)}
            style={{
              width: '48%', borderWidth: 3, borderColor: COLORS.black, borderRadius: 14,
              backgroundColor: COLORS.purple, padding: 12, minHeight: 78, justifyContent: 'center',
              shadowColor: COLORS.black, shadowOffset: { width: 3, height: 3 }, shadowOpacity: 1, shadowRadius: 0, elevation: 2,
            }}
          >
            <Text style={{ fontFamily: F.black, fontSize: 14, color: COLORS.white }} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.7}>
              {showAllBrands ? 'SHOW LESS' : `+ ${Math.max(0, brands.length - 8)} MORE BRANDS`}
            </Text>
            <Text style={{ fontFamily: F.bodyBold, fontSize: 11, color: COLORS.white, marginTop: 4 }}>
              {showAllBrands ? 'tap to collapse' : 'tap to view all'}
            </Text>
          </Pressable>
        </View>
      </View>

      {/* Low stock alerts */}
      {stats && stats.lowItems.length > 0 ? (
        <View style={{ paddingHorizontal: 16, marginTop: 18 }}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
            <Text style={{ fontFamily: F.black, fontSize: 16, color: COLORS.black }}>⚠ Running low</Text>
            <Pressable onPress={() => store.navigate('LowStock', {})}>
              <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.purple }}>Reorder fast →</Text>
            </Pressable>
          </View>
          <View style={{ marginTop: 8, gap: 8 }}>
            {stats.lowItems.map((it) => (
              <Pressable key={it.id} onPress={() => store.navigate('ItemDetail', { itemId: it.id })}>
                <NBCard style={{ flexDirection: 'row', alignItems: 'center', gap: 10, padding: 10 }}>
                  <ItemPhoto item={it} size={52} />
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text style={{ fontFamily: F.bodyBlack, fontSize: 14, color: COLORS.black }} numberOfLines={1}>{it.name}</Text>
                    <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>{it.sku} · {it.brand}</Text>
                  </View>
                  <Sticker text={it.qty <= 0 ? 'OUT!' : `ONLY ${it.qty} LEFT`} variant={it.qty <= 0 ? 'red' : 'purple'} />
                </NBCard>
              </Pressable>
            ))}
          </View>
        </View>
      ) : null}

      {/* Top moving */}
      {stats && stats.topMoving.length > 0 ? (
        <View style={{ paddingHorizontal: 16, marginTop: 18 }}>
          <Text style={{ fontFamily: F.black, fontSize: 16, color: COLORS.black }}>TOP MOVING 🔥 <Text style={{ fontSize: 11, color: COLORS.muted }}>(last 7 days)</Text></Text>
          <View style={{ marginTop: 8, gap: 8 }}>
            {stats.topMoving.map((t) => (
              <Pressable key={t.itemId} onPress={() => store.navigate('ItemDetail', { itemId: t.itemId })}>
                <NBCard style={{ flexDirection: 'row', alignItems: 'center', gap: 10, padding: 10 }}>
                  <ItemPhoto item={{ name: t.name, sku: t.sku, photoUri: t.photoUri, category: '' } as Item} size={52} />
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text style={{ fontFamily: F.bodyBlack, fontSize: 14, color: COLORS.black }} numberOfLines={1}>{t.name}</Text>
                    <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>{t.sku} · {t.soldQty} sold</Text>
                  </View>
                  <Text style={{ fontFamily: F.black, fontSize: 15, color: COLORS.black }}>{inr(t.price)}</Text>
                  <Pressable
                    onPress={() => { store.addToCart(t.itemId, 1); store.toast(`${t.name} added to bill`); }}
                    style={{
                      width: 38, height: 38, borderRadius: 10, borderWidth: 2.5, borderColor: COLORS.black,
                      backgroundColor: COLORS.lime, alignItems: 'center', justifyContent: 'center',
                    }}
                  >
                    <Text style={{ fontFamily: F.black, fontSize: 17, color: COLORS.black }}>+</Text>
                  </Pressable>
                </NBCard>
              </Pressable>
            ))}
          </View>
        </View>
      ) : null}

      {/* Recent movements */}
      {stats && stats.recentMovements.length > 0 ? (
        <View style={{ paddingHorizontal: 16, marginTop: 18 }}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
            <Text style={{ fontFamily: F.black, fontSize: 16, color: COLORS.black }}>Recent movements</Text>
            <Pressable onPress={() => store.navigate('Movements', {})}>
              <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.purple }}>Full ledger →</Text>
            </Pressable>
          </View>
          <NBCard style={{ marginTop: 8, padding: 6 }}>
            {stats.recentMovements.map((m, i) => (
              <View key={m.id} style={{
                flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 7, paddingHorizontal: 6,
                borderBottomWidth: i < stats.recentMovements.length - 1 ? 2 : 0, borderBottomColor: COLORS.borderSoft,
              }}>
                <Text style={{
                  fontFamily: F.bodyBlack, fontSize: 12, minWidth: 52,
                  color: m.delta >= 0 ? COLORS.purple : COLORS.red,
                }}>
                  {m.delta >= 0 ? '+' : ''}{m.delta} pcs
                </Text>
                <View style={{ flex: 1 }}>
                  <Text style={{ fontFamily: F.bodyBold, fontSize: 13, color: COLORS.black }} numberOfLines={1}>{m.itemName}</Text>
                  <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>
                    {m.reason.replace(/_/g, ' ')} · {timeFmt(m.createdAt)}
                  </Text>
                </View>
                <Text style={{ fontFamily: F.bodyBold, fontSize: 11, color: COLORS.muted }}>→ {m.qtyAfter}</Text>
              </View>
            ))}
          </NBCard>
        </View>
      ) : null}

      <View style={{ paddingHorizontal: 16, marginTop: 20, alignItems: 'center' }}>
        <Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.muted, letterSpacing: 1 }}>
          MADE FOR SHOPS THAT MOVE FAST · v1.2.1
        </Text>
      </View>
    </ScrollView>
  );
}

function QuickAction({ label, onPress, bg, fg = COLORS.black }: { label: string; onPress: () => void; bg: string; fg?: string }) {
  return (
    <Pressable
      onPress={onPress}
      android_ripple={{ color: fg === COLORS.white ? 'rgba(255,255,255,0.25)' : 'rgba(10,10,10,0.14)' }}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={({ pressed }) => ({
        backgroundColor: bg, borderWidth: 1.5, borderColor: COLORS.borderSoft, borderRadius: 14, flexBasis: '48%', flexGrow: 1, minWidth: 0,
        paddingHorizontal: 12, paddingVertical: 10, minHeight: 46, justifyContent: 'center',
        opacity: pressed ? 0.88 : 1,
        shadowColor: COLORS.black, shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.08, shadowRadius: 5, elevation: 1,
      })}
    >
      <Text style={{ fontFamily: F.bodyBlack, fontSize: 13, color: fg, flexShrink: 1 }} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.75}>{label}</Text>
    </Pressable>
  );
}

function SearchInline({ value, onChange, onSubmit }: { value: string; onChange: (v: string) => void; onSubmit: () => void }) {
  return (
    <View style={{ marginTop: 8 }}>
      <TextInput
        value={value}
        onChangeText={onChange}
        onSubmitEditing={onSubmit}
        placeholder="Type to search inventory… (name, SKU, OEM, car, rack)"
        placeholderTextColor="#9A9A92"
        returnKeyType="search"
        style={{
          borderWidth: 3, borderColor: COLORS.black, borderRadius: 12, backgroundColor: COLORS.white,
          paddingHorizontal: 12, paddingVertical: 10, fontFamily: F.bodyBold, fontSize: 14, color: COLORS.black,
          shadowColor: COLORS.black, shadowOffset: { width: 3, height: 3 }, shadowOpacity: 1, shadowRadius: 0, elevation: 2,
        }}
      />
    </View>
  );
}
