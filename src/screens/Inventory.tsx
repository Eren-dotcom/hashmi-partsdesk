// (3) Inventory list — big photos, SKU/fitment/price, stock sticker, search.

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, FlatList, Pressable, RefreshControl, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Chip, EmptyState, F, ItemPhoto, NBInput, PriceText, ScreenHeader, Skeleton, Sticker, stockSticker } from '../components';
import { COLORS } from '../constants';
import { useStore } from '../store';
import { getItemByCode, listBrandOptions, listCategories, listItems } from '../db';
import { inr, num } from '../format';
import { locationPath, type Item } from '../types';
import { voiceSearchInfo } from '../services';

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
  const [cats, setCats] = useState<string[]>(['All']);
  const [brands, setBrands] = useState<string[]>(['All']);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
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
    setLoaded(true);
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
          store.navigate('AddPart', { prefillCode: code });
          store.toast('Not in stock list — add this new part');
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
              width: 48, height: 48, borderRadius: 13, borderWidth: 3, borderColor: COLORS.black,
              backgroundColor: COLORS.lime, alignItems: 'center', justifyContent: 'center',
              shadowColor: COLORS.black, shadowOffset: { width: 3, height: 3 }, shadowOpacity: 1, shadowRadius: 0, elevation: 2,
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
          <Pressable
            onPress={() => Alert.alert('Voice search', voiceSearchInfo())}
            style={{
              width: 52, height: 52, borderRadius: 14, borderWidth: 3, borderColor: COLORS.black,
              backgroundColor: COLORS.white, alignItems: 'center', justifyContent: 'center',
              shadowColor: COLORS.black, shadowOffset: { width: 3, height: 3 }, shadowOpacity: 1, shadowRadius: 0, elevation: 2,
            }}
          >
            <Text style={{ fontSize: 20 }}>🎤</Text>
          </Pressable>
        </View>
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
        contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 12, paddingBottom: 130, gap: 10 }}
        ListEmptyComponent={
          loaded ? (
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
          position: 'absolute', right: 18, bottom: insets.bottom + 104, width: 66, height: 66, borderRadius: 33,
          backgroundColor: COLORS.lime, borderWidth: 3, borderColor: COLORS.black, alignItems: 'center', justifyContent: 'center',
          shadowColor: COLORS.black, shadowOffset: { width: 4, height: 4 }, shadowOpacity: 1, shadowRadius: 0, elevation: 5,
        }}
      >
        <Text style={{ fontFamily: F.black, fontSize: 30, color: COLORS.black }}>+</Text>
      </Pressable>
    </View>
  );
}

function InventoryCard({ item, onPress, isOwner }: { item: Item; onPress: () => void; isOwner: boolean }) {
  const path = locationPath(item);
  return (
    <Pressable onPress={onPress}>
      <View style={{
        backgroundColor: COLORS.white, borderWidth: 3, borderColor: COLORS.black, borderRadius: 16,
        padding: 10, flexDirection: 'row', gap: 12,
        shadowColor: COLORS.black, shadowOffset: { width: 4, height: 4 }, shadowOpacity: 1, shadowRadius: 0, elevation: 3,
      }}>
        <ItemPhoto item={item} size={86} />
        <View style={{ flex: 1, gap: 2 }}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
            <Text style={{ flex: 1, fontFamily: F.black, fontSize: 16, color: COLORS.black }} numberOfLines={2}>{item.name}</Text>
            {stockSticker(item)}
          </View>
          <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }} numberOfLines={1}>
            {item.sku}{item.oem ? ` · OEM ${item.oem}` : ''} · {item.brand || 'No brand'}
          </Text>
          <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }} numberOfLines={1}>
            {item.carFitment ? `Fits: ${item.carFitment}` : 'Universal / fitment not set'}
            {path ? ` · ${path}` : ''}
          </Text>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-end', marginTop: 4 }}>
            <View>
              <PriceText value={item.sellingPrice} size={17} />
              {isOwner && item.purchasePrice > 0 ? (
                <Text style={{ fontFamily: F.body, fontSize: 10, color: COLORS.muted }}>cost {inr(item.purchasePrice)}</Text>
              ) : null}
            </View>
            <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.black }}>
              {item.qty} {item.unit || 'pcs'}
            </Text>
          </View>
        </View>
      </View>
    </Pressable>
  );
}
