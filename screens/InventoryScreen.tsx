import React, { useCallback, useEffect, useState } from 'react';
import { View, Text, StyleSheet, FlatList, Pressable, RefreshControl, Image } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect, useNavigation, useRoute } from '@react-navigation/native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { useApp } from '../context/AppContext';
import { colors, radius, spacing } from '../lib/theme';
import { formatINR, formatQty, locationLabel } from '../lib/utils';
import { Chip, EmptyState, GradientButton, SearchBar, Badge } from '../components/ui';
import { Item } from '../lib/types';

export default function InventoryScreen() {
  const nav = useNavigation<any>();
  const route = useRoute<any>();
  const insets = useSafeAreaInsets();
  const { tr, categories, repo, setScanContext, isOwner } = useApp();
  const [items, setItems] = useState<Item[]>([]);
  const [search, setSearch] = useState('');
  const [categoryId, setCategoryId] = useState<number | null>(route.params?.categoryId ?? null);
  const [lowOnly, setLowOnly] = useState(false);
  const [sort, setSort] = useState('name');
  const [refreshing, setRefreshing] = useState(false);
  const [fitmentMake, setFitmentMake] = useState('');

  useEffect(() => {
    if (route.params?.categoryId != null) setCategoryId(route.params.categoryId);
    if (route.params?.search) setSearch(route.params.search);
  }, [route.params?.categoryId, route.params?.search]);

  const load = useCallback(async () => {
    const list = await repo.getItems({
      search,
      categoryId,
      lowStockOnly: lowOnly,
      sort,
      make: fitmentMake || undefined,
    });
    setItems(list);
  }, [repo, search, categoryId, lowOnly, sort, fitmentMake]);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load])
  );

  const onRefresh = async () => {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  };

  const openScanFind = () => {
    setScanContext({ mode: 'find', title: 'Scan to find item' });
    nav.navigate('ScanModal');
  };

  return (
    <SafeAreaView style={styles.safe} edges={['bottom']}>
      <View style={[styles.header, { paddingTop: Math.max(insets.top, 12) + 4 }]}>
        <Text style={styles.title}>{tr('inventory')}</Text>
        <Pressable onPress={() => nav.navigate('AddItem')} style={styles.addBtn}>
          <Ionicons name="add" size={22} color="#fff" />
        </Pressable>
      </View>

      <View style={{ paddingHorizontal: spacing.lg }}>
        <SearchBar
          value={search}
          onChangeText={setSearch}
          placeholder={tr('searchPlaceholder')}
          onScan={openScanFind}
          onSubmit={load}
          onVoice={() => nav.navigate('VoiceSearch')}
        />
      </View>

      <FlatList
        horizontal
        data={[{ id: 0, name: tr('all') } as any, ...categories]}
        keyExtractor={(c) => String(c.id)}
        showsHorizontalScrollIndicator={false}
        style={{ maxHeight: 48, marginTop: 12 }}
        contentContainerStyle={{ paddingHorizontal: spacing.lg }}
        renderItem={({ item: c }) => (
          <Chip
            label={c.name}
            active={(c.id === 0 && !categoryId) || c.id === categoryId}
            onPress={() => setCategoryId(c.id === 0 ? null : c.id)}
            color={c.color}
          />
        )}
      />

      <View style={styles.filterRow}>
        <Chip label="Low stock" active={lowOnly} onPress={() => setLowOnly((v) => !v)} color={colors.warning} />
        <Chip label="Name" active={sort === 'name'} onPress={() => setSort('name')} />
        <Chip label="Qty" active={sort === 'qty_asc'} onPress={() => setSort('qty_asc')} />
        <Chip label="Recent" active={sort === 'recent'} onPress={() => setSort('recent')} />
        <Chip label="Fitment" active={!!fitmentMake} onPress={() => nav.navigate('FitmentSearch', { onSelect: (m: string) => setFitmentMake(m) })} />
      </View>

      <FlatList
        data={items}
        keyExtractor={(i) => String(i.id)}
        contentContainerStyle={{ padding: spacing.lg, paddingBottom: 100 }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.amber} />}
        onRefresh={onRefresh}
        refreshing={refreshing}
        ListEmptyComponent={
          <EmptyState
            icon="cube-outline"
            title={tr('inventoryEmpty')}
            subtitle={tr('inventoryEmptyHint')}
            actionLabel={tr('addFirstPart')}
            onAction={() => nav.navigate('AddItem')}
          />
        }
        renderItem={({ item }) => {
          const status =
            item.qty <= 0 ? 'out' : item.qty <= item.reorder_point ? 'low' : 'ok';
          return (
            <Pressable onPress={() => nav.navigate('ItemDetail', { id: item.id })} style={styles.row}>
              <View style={styles.thumb}>
                {item.photo_uri ? (
                  <Image source={{ uri: item.photo_uri }} style={styles.img} />
                ) : (
                  <Ionicons name="image-outline" size={22} color={colors.textMuted} />
                )}
              </View>
              <View style={{ flex: 1 }}>
                <Text style={styles.name} numberOfLines={1}>{item.name}</Text>
                <Text style={styles.meta} numberOfLines={1}>
                  {item.sku || '—'} · {item.brand || 'No brand'}
                </Text>
                <Text style={styles.loc}>{locationLabel(item.rack, item.shelf, item.bin)}</Text>
              </View>
              <View style={{ alignItems: 'flex-end' }}>
                <Text style={styles.qty}>{formatQty(item.qty)}</Text>
                <Text style={styles.price}>{formatINR(item.selling_price)}</Text>
                {status === 'out' ? (
                  <Badge text="Out" color={colors.red} />
                ) : status === 'low' ? (
                  <Badge text="Low" color={colors.warning} />
                ) : (
                  <Badge text="In Stock" color={colors.green} />
                )}
                {isOwner ? (
                  <Text style={styles.cost}>CP {formatINR(item.purchase_price)}</Text>
                ) : null}
              </View>
            </Pressable>
          );
        }}
      />

      {items.length === 0 ? null : (
        <View style={styles.fab}>
          <GradientButton title={tr('addItem')} icon="add" onPress={() => nav.navigate('AddItem')} />
        </View>
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.bg },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.lg,
    paddingTop: 14, paddingBottom: 10,
  },
  title: { color: colors.text, fontSize: 24, fontWeight: '900' },
  addBtn: {
    width: 40,
    height: 40,
    borderRadius: 12,
    backgroundColor: colors.orange,
    alignItems: 'center',
    justifyContent: 'center',
  },
  filterRow: {
    flexDirection: 'row',
    paddingHorizontal: spacing.lg,
    marginTop: 8,
    flexWrap: 'wrap',
    gap: 4,
  },
  row: {
    flexDirection: 'row',
    backgroundColor: colors.card,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.cardBorder,
    padding: 12,
    marginBottom: 10,
    gap: 12,
    alignItems: 'center',
  },
  thumb: {
    width: 56,
    height: 56,
    borderRadius: 12,
    backgroundColor: colors.input,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  img: { width: 56, height: 56 },
  name: { color: colors.text, fontWeight: '800', fontSize: 15 },
  meta: { color: colors.textSecondary, fontSize: 12, marginTop: 2 },
  loc: { color: colors.amber, fontSize: 11, marginTop: 4, fontWeight: '600' },
  qty: { color: colors.text, fontWeight: '900', fontSize: 18 },
  price: { color: colors.textSecondary, fontSize: 12, marginVertical: 2 },
  cost: { color: colors.textMuted, fontSize: 10, marginTop: 4 },
  fab: { position: 'absolute', left: 20, right: 20, bottom: 16 },
});
