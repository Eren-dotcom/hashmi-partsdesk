import React, { useCallback, useState } from 'react';
import { View, Text, StyleSheet, ScrollView, Pressable, Share } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect, useNavigation } from '@react-navigation/native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useApp } from '../context/AppContext';
import { colors, spacing } from '../lib/theme';
import { formatINR, formatQty, startOfMonth, endOfDay } from '../lib/utils';
import { Card, EmptyState, OutlineButton } from '../components/ui';

export default function ReportsScreen() {
  const nav = useNavigation<any>();
  const { repo, isOwner, stats } = useApp();
  const [month, setMonth] = useState<any>(null);

  useFocusEffect(
    useCallback(() => {
      if (!isOwner) return;
      const from = startOfMonth();
      const to = endOfDay();
      repo.getEarnings(from, to).then(setMonth);
    }, [repo, isOwner])
  );

  if (!isOwner) {
    return (
      <SafeAreaView style={styles.safe}>
        <EmptyState icon="lock-closed" title="Owner only" subtitle="Reports hide cost and profit from staff." />
      </SafeAreaView>
    );
  }

  const exportSummary = async () => {
    const msg = [
      'Hashmi Report',
      `Items: ${stats.itemCount}`,
      `Stock qty: ${stats.totalQty}`,
      `Stock value: ${stats.stockValue}`,
      `Low stock: ${stats.lowStock}`,
      `Pending udhaar: ${stats.pendingUdhaar}`,
      `Month sales: ${month?.sales || 0}`,
      `Month profit: ${month?.netEarning || 0}`,
      `Month GST: ${month?.gst || 0}`,
    ].join('\n');
    await Share.share({ message: msg });
  };

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <View style={styles.header}>
        <Pressable onPress={() => nav.goBack()}><Ionicons name="arrow-back" size={24} color={colors.text} /></Pressable>
        <Text style={styles.title}>Reports</Text>
        <View style={{ width: 24 }} />
      </View>
      <ScrollView contentContainerStyle={{ padding: spacing.lg }}>
        <Card>
          <Text style={styles.h}>Inventory snapshot</Text>
          <Row label="Items" value={String(stats.itemCount)} />
          <Row label="Total qty" value={formatQty(stats.totalQty)} />
          <Row label="Stock value (CP)" value={formatINR(stats.stockValue)} />
          <Row label="Low stock" value={String(stats.lowStock)} />
          <Row label="Out of stock" value={String(stats.outOfStock)} />
        </Card>
        <Card style={{ marginTop: 12 }}>
          <Text style={styles.h}>This month</Text>
          <Row label="Sales" value={formatINR(month?.sales || 0, 2)} />
          <Row label="Net profit" value={formatINR(month?.netEarning || 0, 2)} />
          <Row label="GST collected" value={formatINR(month?.gst || 0, 2)} />
          <Row label="Returns" value={formatINR(month?.returns || 0, 2)} />
          <Row label="Invoices" value={String(month?.invoiceCount || 0)} />
        </Card>
        <OutlineButton title="Share summary" onPress={exportSummary} style={{ marginTop: 16 }} icon="share-outline" />
        <OutlineButton title="Open earnings" onPress={() => nav.navigate('Earnings')} style={{ marginTop: 10 }} />
      </ScrollView>
    </SafeAreaView>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <View style={{ flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 6 }}>
      <Text style={{ color: colors.textSecondary }}>{label}</Text>
      <Text style={{ color: colors.text, fontWeight: '800' }}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.bg },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: spacing.lg, paddingTop: 14, paddingBottom: 10 },
  title: { color: colors.text, fontSize: 18, fontWeight: '800' },
  h: { color: colors.text, fontWeight: '800', marginBottom: 8 },
});
