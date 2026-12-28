// Global stock ledger — every IN/OUT ever recorded, searchable.

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { FlatList, Pressable, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { EmptyState, F, NBInput, ScreenHeader, Skeleton, Sticker, ledgerReasonLabel } from '../components';
import { COLORS } from '../constants';
import { useStore } from '../store';
import { listRecentLedger } from '../db';
import { dateTimeFmt } from '../format';

export function MovementsScreen() {
  const store = useStore();
  const insets = useSafeAreaInsets();
  const [query, setQuery] = useState('');
  const [rows, setRows] = useState<Array<any>>([]);
  const [loaded, setLoaded] = useState(false);

  const load = useCallback(async () => {
    setRows(await listRecentLedger(250, query));
    setLoaded(true);
  }, [query]);

  useEffect(() => { void load(); }, [load, store.version]);

  const totals = useMemo(() => ({
    inPcs: rows.filter((r) => r.delta > 0).reduce((s, r) => s + r.delta, 0),
    outPcs: rows.filter((r) => r.delta < 0).reduce((s, r) => s + Math.abs(r.delta), 0),
  }), [rows]);

  return (
    <View style={{ flex: 1, backgroundColor: COLORS.bg, paddingTop: insets.top + 4 }}>
      <ScreenHeader title="Stock Movements" subtitle={`${totals.inPcs} in · ${totals.outPcs} out (shown)`} onBack={store.goBack} badge={<Sticker text="LEDGER" variant="lime" />} />
      <View style={{ paddingHorizontal: 16 }}>
        <NBInput value={query} onChangeText={setQuery} placeholder="Search part, SKU or reason (SALE, STOCK_IN…)" />
      </View>
      <FlatList
        data={rows}
        keyExtractor={(r) => r.id}
        contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 12, paddingBottom: 30, gap: 8 }}
        ListEmptyComponent={loaded ? (
          <EmptyState stickerText="NO MOVEMENTS" art="movements" title="Ledger is empty" message="Every stock IN/OUT, sale, return and transfer lands here automatically. Add a part to start the trail." />
        ) : <View style={{ paddingTop: 2 }}><View style={{ gap: 10, padding: 4 }}><Skeleton height={92} /><Skeleton height={92} /><Skeleton height={92} /></View></View>}
        renderItem={({ item }) => (
          <Pressable onPress={() => store.navigate('ItemDetail', { itemId: item.itemId })}>
            <View style={{
              flexDirection: 'row', gap: 10, alignItems: 'center', backgroundColor: COLORS.white,
              borderWidth: 3, borderColor: COLORS.black, borderRadius: 13, padding: 10,
              shadowColor: COLORS.black, shadowOffset: { width: 3, height: 3 }, shadowOpacity: 1, shadowRadius: 0, elevation: 2,
            }}>
              <Text style={{
                fontFamily: F.bodyBlack, fontSize: 14, minWidth: 64,
                color: item.delta >= 0 ? COLORS.purple : COLORS.red,
              }}>
                {item.delta > 0 ? '+' : ''}{item.delta}
              </Text>
              <View style={{ flex: 1 }}>
                <Text style={{ fontFamily: F.bodyBold, fontSize: 13, color: COLORS.black }} numberOfLines={1}>{item.itemName}</Text>
                <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }} numberOfLines={1}>
                  {ledgerReasonLabel(item.reason)} · {item.sku} · {dateTimeFmt(item.createdAt)}
                </Text>
                {item.note ? <Text style={{ fontFamily: F.body, fontSize: 10, color: COLORS.muted }} numberOfLines={1}>{item.note} · by {item.createdBy}</Text> : null}
              </View>
              <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.muted }}>→ {item.qtyAfter}</Text>
            </View>
          </Pressable>
        )}
      />
    </View>
  );
}
