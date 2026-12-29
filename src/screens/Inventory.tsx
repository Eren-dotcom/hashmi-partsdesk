// (3) Inventory list — big photos, SKU/fitment/price, stock sticker, search.

import { useCallback, useEffect, useMemo, useState } from 'react';
import { FlatList, Pressable, RefreshControl, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Chip, EmptyState, F, ItemPhoto, NBButton, NBCard, NBInput, PriceText, ScreenHeader, Skeleton, Sticker, stockSticker } from '../components';
import { COLORS } from '../constants';
import { useStore } from '../store';
import { getItemByCode, listBrandOptions, listCategories, listItems, normalizeCatalogKey, searchCatalog, type CatalogEntry } from '../db';
import { searchCatalogueSemantic } from '../catalogue';
import { describeCatalogueFilters, type ScoredPart } from '../semantic';
import { inr, num } from '../format';
import { locationPath, type Item } from '../types';

type SortKey = 'name' | 'qtyAsc' | 'priceAsc' | 'priceDesc' | 'newest';

export function InventoryScreen({ params }: { params: Record<string, any> }) {
  const store = useStore();
  const insets = useSafeAreaInsets();
  const [query, setQuery] = useState<string>(params.query || '');
  const [category, setCategory] = useState<string>(params.category || 'All');
  const [brand, setBrand] = useState<string>(params.brand || 'All');
  const [onlyLow, setOnlyLow] = useState(false);
  const [sort, setSort] = useState<SortKey>('name');
  const [items, setItems] = useState<Item[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [loadErr, setLoadErr] = useState('');
  const [cats, setCats] = useState<string[]>(['All']);
  const [brands, setBrands] = useState<string[]>(['All']);
  const [refreshing, setRefreshing] = useState(false);
  const [catalogHits, setCatalogHits] = useState<CatalogEntry[]>([]);
  const [offlineHits, setOfflineHits] = useState<ScoredPart[]>([]);

  // Catalog hits for the current search (offline knowledge cache) — shown
  // under the search box, excluding anything already in stock.
  useEffect(() => {
    const q = query.trim();
    if (!q) { setCatalogHits([]); return; }
    let alive = true;
    const t = setTimeout(() => {
      void searchCatalog(q, 8).then((hits) => {
        if (!alive) return;
        const stockKeys = new Set<string>();
        items.forEach((it) => {
          [it.sku, it.oem, it.barcode].forEach((v) => { const n = normalizeCatalogKey(v); if (n) stockKeys.add(n); });
        });
        setCatalogHits(hits.filter((h) => ![h.code, h.oem, h.sku].map(normalizeCatalogKey).filter(Boolean).some((n) => stockKeys.has(n))));
      }).catch(() => undefined);
    }, 300);
    return () => { alive = false; clearTimeout(t); };
  }, [query, items]);

  // Bundled offline catalogue hits for the same search (separate section,
  // never mixed with owned stock or seed rows; silent until catalogue ready).
  useEffect(() => {
    const q = query.trim();
    if (!q || store.catalogueStatus.stage !== 'ready') { setOfflineHits([]); return; }
    let alive = true;
    const t = setTimeout(() => {
      void searchCatalogueSemantic(q, { limit: 6, offset: 0, catalogueFilters: store.catalogueFilters }).then((res) => {
        if (alive) setOfflineHits(res.items);
      }).catch(() => { if (alive) setOfflineHits([]); });
    }, 450);
    return () => { alive = false; clearTimeout(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, store.catalogueStatus.stage, store.catalogueFilters]);

  const load = useCallback(async () => {
    try {
    const [list, c, b] = await Promise.all([
      listItems({
        query,
        category,
        brand,
        onlyLow,
        sort,
        locationPathPrefix: params.locationPathPrefix || undefined,
      }),
      listCategories(),
      listBrandOptions(),
    ]);
    // Items may carry custom categories/brands not yet in settings — surface them.
    const extraCats = Array.from(new Set(list.map((i) => i.category).filter(Boolean)));
    const extraBrands = Array.from(new Set(list.map((i) => i.brand).filter(Boolean)));
    setCats(['All', ...Array.from(new Set([...c, ...extraCats]))]);
    setBrands(['All', ...Array.from(new Set([...b, ...extraBrands]))]);
    setItems(list);
    setLoadErr('');
    } catch (e:any) {
      setLoadErr(e?.message || 'Could not load inventory');
    } finally {
      setLoaded(true);
    }
  }, [query, category, brand, onlyLow, sort, params.locationPathPrefix]);

  useEffect(() => { void load(); }, [load, store.version]);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    try { await load(); } finally { setRefreshing(false); }
  }, [load]);

  const totalUnits = useMemo(() => items.reduce((s, i) => s + i.qty, 0), [items]);

  const scanToFind = useCallback(() => {
    store.openScanner({
      title: 'Scan to find part',
      mode: 'single',
      defaultDirection: 'IN',
      onCode: async (code) => {
        const item = await getItemByCode(code);
        store.closeScanner();
        if (item) {
          store.navigate('ItemDetail', { itemId: item.id });
        } else {
          store.navigate('CodeLookup', { code });
          store.toast('Not in stock list — fetching real details…');
        }
      },
    });
  }, [store]);

  return (
    <View style={{ flex: 1, backgroundColor: COLORS.bg, paddingTop: insets.top + 4 }}>
      <ScreenHeader
        title="Inventory"
        subtitle={`${num(items.length)} parts · ${num(totalUnits)} pcs shown`}
        badge={<Sticker text={`${num(items.length)}`} variant="lime" />}
        right={
          <Pressable
            onPress={scanToFind}
            style={{
              width: 48, height: 48, borderRadius: 16, borderWidth: 1, borderColor: COLORS.borderSoft,
              backgroundColor: COLORS.lime, alignItems: 'center', justifyContent: 'center',
              }}
          >
            <Text style={{ fontFamily: F.black, fontSize: 10, color: COLORS.black }}>SCAN</Text>
          </Pressable>
        }
      />

      <View style={{ paddingHorizontal: 16, gap: 8 }}>
        <View style={{ flexDirection: 'row', gap: 8, alignItems: 'flex-end' }}>
          <View style={{ flex: 1 }}>
            <NBInput
              value={query}
              onChangeText={setQuery}
              placeholder="Search name, SKU, OEM, brand, car, rack…"
              returnKeyType="search"
            />
          </View>
        </View>
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <NBButton title="🔗 Import from link" variant="lime" onPress={() => store.navigate('LinkImport', {})} style={{ flex: 1, paddingVertical: 9, minHeight: 44 }} textStyle={{ fontSize: 12 }} />
          <NBButton title="▦ Bulk import" variant="white" onPress={() => store.navigate('BulkImport', {})} style={{ flex: 1, paddingVertical: 9, minHeight: 44 }} textStyle={{ fontSize: 12 }} />
          <NBButton title="▤ Catalog" variant="white" onPress={() => store.navigate('Catalog', {})} style={{ flex: 1, paddingVertical: 9, minHeight: 44 }} textStyle={{ fontSize: 12 }} />
        </View>
        {catalogHits.length > 0 ? (
          <NBCard style={{ gap: 6 }}>
            <Sticker text="IN CATALOG — NOT IN STOCK" variant="purple" />
            {catalogHits.map((h) => {
              const code = h.code || h.oem || h.sku;
              const isSeed = h.source === 'seed';
              return (
                <Pressable
                  key={h.id}
                  onPress={() => { if (code) store.navigate('CodeLookup', { code }); else store.navigate('Catalog', { query: h.name }); }}
                  style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 4 }}
                  accessibilityLabel={`Catalog hit ${h.name}`}
                >
                  <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.purple }}>▦</Text>
                  <View style={{ flex: 1 }}>
                    <Text style={{ fontFamily: F.bodyBlack, fontSize: 13, color: COLORS.black }} numberOfLines={1}>{h.name || code}</Text>
                    <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }} numberOfLines={1}>
                      {[h.oem && `OEM ${h.oem}`, h.sku && `SKU ${h.sku}`, h.brand, isSeed ? null : h.source].filter(Boolean).join(' · ')}
                    </Text>
                  </View>
                  <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.purple }}>{code ? 'Add →' : 'View →'}</Text>
                </Pressable>
              );
            })}
          </NBCard>
        ) : null}
        {offlineHits.length > 0 ? (
          <NBCard style={{ gap: 6 }}>
            <Sticker text={`CATALOGUE · ${num(store.catalogueStatus.count)} REFERENCE`} variant="lime" />
            <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>
              From the bundled offline catalogue — reference only, not your stock. Tap for details.
            </Text>
            {describeCatalogueFilters(store.catalogueFilters).length ? (
              <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>
                Catalogue filters active: {describeCatalogueFilters(store.catalogueFilters).join(' · ')} — change them in the Catalogue tab.
              </Text>
            ) : null}
            {offlineHits.map((h) => (
              <Pressable
                key={h.part.id}
                onPress={() => store.navigate('CatalogueDetail', { partId: h.part.id })}
                style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 4 }}
                accessibilityLabel={`Catalogue part ${h.part.name}`}
              >
                <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.purple }}>📚</Text>
                <View style={{ flex: 1 }}>
                  <Text style={{ fontFamily: F.bodyBlack, fontSize: 13, color: COLORS.black }} numberOfLines={1}>{h.part.name}</Text>
                  <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }} numberOfLines={1}>
                    {[h.part.brand, h.part.oem && `OEM ${h.part.oem}`, h.part.partNumber && `#${h.part.partNumber}`, h.reasons[0]].filter(Boolean).join(' · ')}
                  </Text>
                </View>
                <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.purple }}>View →</Text>
              </Pressable>
            ))}
          </NBCard>
        ) : null}
        {params.locationPathPrefix ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <Sticker text={`LOC: ${String(params.locationPathPrefix)}`} variant="purple" />
            <Pressable onPress={() => store.navigate('Inventory', { query, category, brand })}>
              <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.purple }}>Clear location filter ✕</Text>
            </Pressable>
          </View>
        ) : null}
        <FlatList
          horizontal showsHorizontalScrollIndicator={false} data={cats}
          keyExtractor={(c) => `cat-${c}`}
          contentContainerStyle={{ gap: 8, paddingVertical: 2 }}
          renderItem={({ item }) => <Chip label={item} selected={category === item} onPress={() => setCategory(item)} small />}
        />
        <FlatList
          horizontal showsHorizontalScrollIndicator={false} data={brands}
          keyExtractor={(b) => `brand-${b}`}
          contentContainerStyle={{ gap: 8, paddingVertical: 2 }}
          renderItem={({ item }) => <Chip label={item} selected={brand === item} onPress={() => setBrand(item)} small />}
        />
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
          <Chip label={onlyLow ? '⚠ Low only ✓' : 'Low only'} selected={onlyLow} onPress={() => setOnlyLow((v) => !v)} small />
          {([
            ['name', 'A–Z'],
            ['qtyAsc', 'Qty ↑'],
            ['priceAsc', 'Price ↑'],
            ['priceDesc', 'Price ↓'],
            ['newest', 'Newest'],
          ] as Array<[SortKey, string]>).map(([k, label]) => (
            <Chip key={k} label={label} selected={sort === k} onPress={() => setSort(k)} small />
          ))}
        </View>
      </View>

      <FlatList
        data={items}
        keyExtractor={(i) => i.id}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void onRefresh()} colors={[COLORS.black]} tintColor={COLORS.black} progressBackgroundColor={COLORS.lime} />}
        contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 12, paddingBottom: insets.bottom + 96, gap: 10 }}
        ListEmptyComponent={
          loadErr ? (
            <NBCard style={{ gap: 8 }}>
              <Text style={{ fontFamily: F.black, fontSize: 15, color: COLORS.red }}>⚠ LOAD FAILED</Text>
              <Text style={{ fontFamily: F.body, fontSize: 12, color: COLORS.muted }}>{loadErr}</Text>
              <NBButton title="↻ Retry" onPress={() => void load()} />
            </NBCard>
          ) : loaded ? (
            items.length === 0 ? (
              <EmptyState
                stickerText="0 PARTS" art={query || category !== 'All' || brand !== 'All' ? 'search' : 'inventory'}
                title={query || category !== 'All' || brand !== 'All' ? 'Nothing matches that search' : 'Inventory is empty'}
                message={query || category !== 'All' || brand !== 'All'
                  ? 'Try a different name, SKU, OEM, car model or rack.'
                  : 'No parts yet. Scan a barcode or add your first part — the shelf starts at a true 0.'}
                actionLabel="＋ Add Part"
                onAction={() => store.navigate('AddPart', {})}
              />
            ) : (
              <View />
            )
          ) : (
            <View style={{ gap: 10, paddingTop: 4 }}>
              <Skeleton height={106} />
              <Skeleton height={106} />
              <Skeleton height={106} />
              <Skeleton height={106} />
            </View>
          )
        }
        renderItem={({ item }) => <InventoryCard item={item} onPress={() => store.navigate('ItemDetail', { itemId: item.id })} isOwner={store.isOwner} />}
      />

      {/* FAB */}
      <Pressable
        onPress={() => store.navigate('AddPart', {})}
        style={{
          position: 'absolute', right: 18, bottom: insets.bottom + 84, width: 60, height: 60, borderRadius: 30,
          backgroundColor: COLORS.lime, borderWidth: 1, borderColor: COLORS.borderSoft, alignItems: 'center', justifyContent: 'center',
          }}
      >
        <Text style={{ fontFamily: F.black, fontSize: 30, color: COLORS.black }}>+</Text>
      </Pressable>
    </View>
  );
}

function InventoryCard({ item, onPress, isOwner }: { item: Item; onPress: () => void; isOwner: boolean }) {
  const path = locationPath(item);
  // Stock progress from real qty vs the item's own min-stock level only.
  const minLevel = item.minStockLevel || 0;
  const stockPct = item.qty <= 0 ? 0 : minLevel > 0 ? Math.min(100, Math.max(6, Math.round((item.qty / (minLevel * 2)) * 100))) : 100;
  const stockBar = item.qty <= 0 || (minLevel > 0 && item.qty <= minLevel) ? COLORS.red : item.qty <= minLevel * 2 ? COLORS.black : COLORS.lime;
  return (
    <Pressable onPress={onPress} accessibilityLabel={`${item.name}, ${item.qty} in stock`}>
      <View style={{
        backgroundColor: COLORS.white, borderWidth: 1, borderColor: COLORS.borderSoft, borderRadius: 16,
        padding: 12, flexDirection: 'row', gap: 12,
      }}>
        <ItemPhoto item={item} size={80} />
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
            <Text style={{ flex: 1, minWidth: 0, fontFamily: F.black, fontSize: 16, color: COLORS.black }} numberOfLines={2}>{item.name}</Text>
            {stockSticker(item)}
          </View>
          <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }} numberOfLines={1}>
            {item.sku}{item.oem ? ` · OEM ${item.oem}` : ''} · {item.brand || 'No brand'}
          </Text>
          <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }} numberOfLines={1}>
            {item.carFitment ? `Fits: ${item.carFitment}` : 'Universal / fitment not set'}
            {path ? ` · ${path}` : ''}
          </Text>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-end', marginTop: 4, gap: 8 }}>
            <View style={{ flexShrink: 1, minWidth: 0 }}>
              <PriceText value={item.sellingPrice} size={17} />
              {isOwner && item.purchasePrice > 0 ? (
                <Text style={{ fontFamily: F.body, fontSize: 10, color: COLORS.muted }}>cost {inr(item.purchasePrice)}</Text>
              ) : null}
            </View>
            <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.black }}>
              {item.qty} {item.unit || 'pcs'}
            </Text>
          </View>
          <View style={{ marginTop: 6 }}>
            <View style={{ height: 6, borderRadius: 999, backgroundColor: COLORS.surface, overflow: 'hidden' }}>
              <View style={{ height: '100%', width: `${stockPct}%`, borderRadius: 999, backgroundColor: stockBar }} />
            </View>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginTop: 3 }}>
              <Text style={{ fontFamily: F.body, fontSize: 10, color: COLORS.muted }}>Stock level</Text>
              <Text style={{ fontFamily: F.body, fontSize: 10, color: COLORS.muted }}>
                {minLevel > 0 ? `min ${minLevel}` : 'no min set'}
              </Text>
            </View>
          </View>
        </View>
      </View>
    </Pressable>
  );
}
