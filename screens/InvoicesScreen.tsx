import React, { useCallback, useState } from 'react';
import { View, Text, StyleSheet, FlatList, Pressable, RefreshControl } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect, useNavigation } from '@react-navigation/native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { useApp } from '../context/AppContext';
import { colors, radius, spacing } from '../lib/theme';
import { formatINR } from '../lib/utils';
import { Badge, EmptyState, GradientButton, SearchBar } from '../components/ui';
import { Invoice } from '../lib/types';

export default function InvoicesScreen() {
  const nav = useNavigation<any>();
  const insets = useSafeAreaInsets();
  const { repo, setScanContext, tr } = useApp();
  const [list, setList] = useState<Invoice[]>([]);
  const [search, setSearch] = useState('');
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    setList(await repo.getInvoices(search));
  }, [repo, search]);

  useFocusEffect(useCallback(() => { load(); }, [load]));

  return (
    <SafeAreaView style={styles.safe} edges={['bottom']}>
      <View style={[styles.header, { paddingTop: Math.max(insets.top, 12) + 4 }]}>
        <Text style={styles.title}>{tr('invoices')}</Text>
        <Pressable
          onPress={() => {
            setScanContext({ mode: 'khata', title: 'Scan invoice QR' });
            nav.navigate('ScanModal');
          }}
        >
          <Ionicons name="qr-code-outline" size={22} color={colors.amber} />
        </Pressable>
      </View>
      <View style={{ paddingHorizontal: spacing.lg }}>
        <SearchBar value={search} onChangeText={setSearch} placeholder="Invoice no / customer / QR" onSubmit={load} onScan={() => {
          setScanContext({ mode: 'khata', title: 'Scan invoice QR' });
          nav.navigate('ScanModal');
        }} />
      </View>

      <FlatList
        data={list}
        keyExtractor={(i) => String(i.id)}
        contentContainerStyle={{ padding: spacing.lg, paddingBottom: 100 }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={async () => { setRefreshing(true); await load(); setRefreshing(false); }} tintColor={colors.amber} />}
        ListEmptyComponent={
          <EmptyState
            icon="document-text-outline"
            title="No invoices yet"
            subtitle="Create a GST invoice — stock decreases on save with oversell guard."
            actionLabel={tr('newInvoice')}
            onAction={() => nav.navigate('NewInvoice')}
          />
        }
        renderItem={({ item }) => (
          <Pressable onPress={() => nav.navigate('InvoiceDetail', { id: item.id })} style={styles.row}>
            <View style={{ flex: 1 }}>
              <Text style={styles.no}>{item.invoice_no}</Text>
              <Text style={styles.cust}>{item.customer_name || 'Walk-in'} · {item.customer_phone || '—'}</Text>
              <Text style={styles.date}>{new Date(item.created_at).toLocaleString('en-IN')}</Text>
            </View>
            <View style={{ alignItems: 'flex-end', gap: 6 }}>
              <Text style={styles.amt}>{formatINR(item.grand_total)}</Text>
              <Badge
                text={item.payment_status}
                color={
                  item.payment_status === 'Paid'
                    ? colors.green
                    : item.payment_status === 'Partial'
                      ? colors.warning
                      : colors.red
                }
              />
            </View>
          </Pressable>
        )}
      />

      <View style={styles.fab}>
        <GradientButton title={tr('newInvoice')} icon="add" onPress={() => nav.navigate('NewInvoice')} />
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.bg },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: spacing.lg, paddingTop: 14, paddingBottom: 10 },
  title: { color: colors.text, fontSize: 24, fontWeight: '900' },
  row: {
    flexDirection: 'row',
    backgroundColor: colors.card,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.cardBorder,
    padding: 14,
    marginBottom: 10,
  },
  no: { color: colors.amber, fontWeight: '900', fontSize: 15 },
  cust: { color: colors.text, marginTop: 4, fontWeight: '600' },
  date: { color: colors.textMuted, fontSize: 11, marginTop: 4 },
  amt: { color: colors.text, fontWeight: '900', fontSize: 16 },
  fab: { position: 'absolute', left: 20, right: 20, bottom: 16 },
});
