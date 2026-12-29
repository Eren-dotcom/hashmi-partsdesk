// Invoice history — search HSH numbers / customers, tap to open.

import { useCallback, useEffect, useMemo, useState } from 'react';
import { FlatList, Pressable, RefreshControl, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { EmptyState, F, NBCard, NBInput, ScreenHeader, Segmented, Skeleton, Sticker } from '../components';
import { COLORS } from '../constants';
import { useStore } from '../store';
import { listInvoices } from '../db';
import { dateFmt, inr, num } from '../format';
import type { Invoice } from '../types';

type Filter = 'ALL' | 'Paid' | 'Partial' | 'Pending';

export function InvoicesScreen() {
  const store = useStore();
  const insets = useSafeAreaInsets();
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>('ALL');
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    setInvoices(await listInvoices(query, 200));
    setLoaded(true);
  }, [query]);

  useEffect(() => { void load(); }, [load, store.version]);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    try { await load(); } finally { setRefreshing(false); }
  }, [load]);

  const filtered = useMemo(
    () => (filter === 'ALL' ? invoices : invoices.filter((i) => i.status === filter)),
    [invoices, filter],
  );
  const totalShown = useMemo(() => filtered.reduce((s, i) => s + i.total, 0), [filtered]);

  return (
    <View style={{ flex: 1, backgroundColor: COLORS.bg, paddingTop: insets.top + 4 }}>
      <ScreenHeader title="Invoices" subtitle={`${num(filtered.length)} bills · ${inr(totalShown)} shown`} onBack={store.goBack} badge={<Sticker text="HSH" variant="lime" />} />
      <View style={{ paddingHorizontal: 16, gap: 10 }}>
        <NBInput value={query} onChangeText={setQuery} placeholder="Search HSH-0001, customer, mobile…" />
        <Segmented
          options={[
            { value: 'ALL', label: 'All' },
            { value: 'Paid', label: 'Paid' },
            { value: 'Partial', label: 'Partial' },
            { value: 'Pending', label: 'Pending' },
          ]}
          value={filter}
          onChange={setFilter}
        />
      </View>
      <FlatList
        data={filtered}
        keyExtractor={(i) => i.id}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void onRefresh()} colors={[COLORS.black]} tintColor={COLORS.black} progressBackgroundColor={COLORS.lime} />}
        contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 12, paddingBottom: insets.bottom + 86, gap: 10 }}
        ListEmptyComponent={loaded ? (
          <EmptyState
            stickerText="NO BILLS" art="invoice"
            title="No invoices yet"
            message="Bills you charge in Fast Billing appear here with HSH numbers. Search finds them by number, name or mobile."
            actionLabel="⚡ Start a bill"
            onAction={() => store.resetTo('Billing', {})}
          />
        ) : <View style={{ paddingTop: 2 }}><View style={{ gap: 10, padding: 4 }}><Skeleton height={92} /><Skeleton height={92} /><Skeleton height={92} /></View></View>}
        renderItem={({ item }) => (
          <Pressable onPress={() => store.navigate('InvoiceView', { invoiceId: item.id })}>
            <NBCard style={{ padding: 12 }}>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                <Text style={{ fontFamily: F.black, fontSize: 16, color: COLORS.black }}>{item.invoiceNo}</Text>
                <Sticker
                  text={item.status.toUpperCase()}
                  variant={item.status === 'Paid' ? 'lime' : item.status === 'Partial' ? 'purple' : 'black'}
                />
              </View>
              <Text style={{ fontFamily: F.bodyBold, fontSize: 13, color: COLORS.black, marginTop: 4 }} numberOfLines={1}>
                {item.customerName}
                {item.customerPhone ? ` · ${item.customerPhone}` : ''}
              </Text>
              <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>
                {dateFmt(item.createdAt)} · {item.paymentMode || '—'} · Paid {inr(item.paidAmount)} / {inr(item.total)}
                {item.total - item.paidAmount > 0.001 ? ` · due ${inr(item.total - item.paidAmount)}` : ''}
              </Text>
            </NBCard>
          </Pressable>
        )}
      />
    </View>
  );
}
