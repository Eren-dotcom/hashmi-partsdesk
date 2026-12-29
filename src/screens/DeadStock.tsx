// Dead stock — stocked parts with no movement for 90+ days, the cash
// locked in them, and a margin-safe clearance suggestion per part
// (10% at 90d · 20% at 180d · 30% at 365d, never below purchase cost).

import { useCallback, useEffect, useState } from 'react';
import { Pressable, RefreshControl, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { F, ItemPhoto, NBCard, ScreenHeader, Skeleton, Sticker } from '../components';
import { COLORS } from '../constants';
import { useStore } from '../store';
import { listDeadStock, type DeadStockItemRow } from '../db';
import { marginPct, suggestedClearancePrice } from '../features';
import { inr, num } from '../format';
import type { Item } from '../types';

export function DeadStockScreen() {
  const store = useStore();
  const insets = useSafeAreaInsets();
  const [rows, setRows] = useState<DeadStockItemRow[] | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    const list = await listDeadStock(90).catch(() => [] as DeadStockItemRow[]);
    setRows(list);
  }, []);

  useEffect(() => { void load(); }, [load, store.version]);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    try { await load(); } finally { setRefreshing(false); }
  }, [load]);

  const locked = (rows || []).reduce((s, r) => s + r.costValue, 0);

  return (
    <ScrollView keyboardShouldPersistTaps="handled" style={{ flex: 1, backgroundColor: COLORS.bg }}
      contentContainerStyle={{ paddingTop: insets.top + 4, paddingBottom: insets.bottom + 86 }}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void onRefresh()} colors={[COLORS.black]} tintColor={COLORS.black} progressBackgroundColor={COLORS.lime} />}>
      <ScreenHeader title="Dead Stock" subtitle="No sale in 90+ days · clear it smart" onBack={store.goBack}
        badge={<Sticker text={rows ? `${rows.length}` : '…'} variant="purple" />} />
      <View style={{ paddingHorizontal: 16, gap: 12 }}>
        <View style={{
          backgroundColor: COLORS.black, borderRadius: 16, padding: 18, gap: 4,
          shadowColor: COLORS.black, shadowOffset: { width: 0, height: 4 }, shadowOpacity: 0.18, shadowRadius: 10, elevation: 3,
        }}>
          <Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.lime, letterSpacing: 1 }}>CASH LOCKED IN DEAD STOCK</Text>
          <Text style={{ fontFamily: F.black, fontSize: 32, color: COLORS.white }} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.6}>
            {inr(locked)}
          </Text>
          <Text style={{ fontFamily: F.body, fontSize: 12, color: COLORS.white }}>
            {rows ? `${num(rows.length)} part${rows.length === 1 ? '' : 's'} sitting unsold — suggestions below never go under your purchase cost.` : 'Checking the shelf…'}
          </Text>
        </View>

        {!rows ? (
          <View style={{ gap: 10 }}><Skeleton height={104} /><Skeleton height={104} /><Skeleton height={104} /></View>
        ) : rows.length === 0 ? (
          <NBCard style={{ gap: 8, alignItems: 'center' }}>
            <Text style={{ fontSize: 34 }}>✨</Text>
            <Text style={{ fontFamily: F.black, fontSize: 16, color: COLORS.black, textAlign: 'center' }}>No dead stock</Text>
            <Text style={{ fontFamily: F.body, fontSize: 12, color: COLORS.muted, textAlign: 'center' }}>
              Everything on the shelf has moved within 90 days. Nothing locked up — nice.
            </Text>
          </NBCard>
        ) : (
          rows.map((r) => {
            const sug = suggestedClearancePrice(r.sellingPrice, r.purchasePrice, r.ageDays);
            const margin = marginPct(r.sellingPrice, r.purchasePrice);
            return (
              <Pressable key={r.itemId} onPress={() => store.navigate('ItemDetail', { itemId: r.itemId })}>
                <NBCard style={{ flexDirection: 'row', gap: 12, padding: 12 }}>
                  <ItemPhoto item={{ name: r.name, sku: r.sku, photoUri: r.photoUri, category: r.category } as Item} size={72} />
                  <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
                    <Text style={{ fontFamily: F.black, fontSize: 15, color: COLORS.black }} numberOfLines={2}>{r.name}</Text>
                    <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }} numberOfLines={1}>
                      {[r.sku, r.brand, `${r.qty} ${r.unit}`].filter(Boolean).join(' · ')}
                    </Text>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 2 }}>
                      <Sticker text={`NO SALE · ${r.ageDays} DAYS`} variant="black" />
                      <Sticker text={`${inr(r.costValue)} LOCKED`} variant="white" />
                    </View>
                    <Text style={{ fontFamily: F.bodyBold, fontSize: 12, color: COLORS.black }} numberOfLines={1}>
                      Now {inr(r.sellingPrice)}
                      {margin > 0 ? ` · margin ${margin}%` : ''}
                      {'  →  '}
                      <Text style={{ color: COLORS.purple }}>suggest {inr(sug.price)}{sug.pct ? ` (−${sug.pct}%)` : ''}{sug.flooredAtCost ? ' · at your cost' : ''}</Text>
                    </Text>
                  </View>
                </NBCard>
              </Pressable>
            );
          })
        )}
      </View>
    </ScrollView>
  );
}
