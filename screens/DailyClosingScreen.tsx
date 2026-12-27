import React, { useCallback, useState } from 'react';
import { View, Text, StyleSheet, ScrollView, Pressable } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect, useNavigation } from '@react-navigation/native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useApp } from '../context/AppContext';
import { colors, spacing } from '../lib/theme';
import { formatINR, formatQty } from '../lib/utils';
import { Card, EmptyState } from '../components/ui';

export default function DailyClosingScreen() {
  const nav = useNavigation<any>();
  const { repo, isOwner } = useApp();
  const [data, setData] = useState<any>(null);
  const [dead, setDead] = useState<any[]>([]);

  useFocusEffect(
    useCallback(() => {
      if (!isOwner) return;
      (async () => {
        setData(await repo.getDailyClosing());
        setDead(await repo.getDeadStock(90));
      })();
    }, [repo, isOwner])
  );

  if (!isOwner) {
    return (
      <SafeAreaView style={styles.safe}>
        <EmptyState icon="lock-closed" title="Owner only" />
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <View style={styles.header}>
        <Pressable onPress={() => nav.goBack()}><Ionicons name="arrow-back" size={24} color={colors.text} /></Pressable>
        <Text style={styles.title}>Daily closing</Text>
        <View style={{ width: 24 }} />
      </View>
      <ScrollView contentContainerStyle={{ padding: spacing.lg }}>
        <Card>
          <Text style={styles.h}>Today</Text>
          <Row label="Sales" value={formatINR(data?.sales || 0, 2)} />
          <Row label="Profit" value={formatINR(data?.netEarning || 0, 2)} />
          <Row label="Cash" value={formatINR(data?.cash || 0, 2)} />
          <Row label="UPI" value={formatINR(data?.upi || 0, 2)} />
          <Row label="Udhaar" value={formatINR(data?.udhaar || 0, 2)} />
          <Row label="Stock IN" value={formatQty(data?.todayIn || 0)} />
          <Row label="Stock OUT" value={formatQty(data?.todayOut || 0)} />
          <Row label="Invoices" value={String(data?.invoiceCount || 0)} />
        </Card>

        <Text style={[styles.h, { marginTop: 20 }]}>Top sellers today</Text>
        {(data?.topParts || []).length === 0 ? (
          <Card><Text style={{ color: colors.textMuted }}>No sales yet today</Text></Card>
        ) : (
          (data.topParts as any[]).map((p) => (
            <Card key={p.name} style={{ marginBottom: 8 }}>
              <Text style={{ color: colors.text, fontWeight: '700' }}>{p.name}</Text>
              <Text style={{ color: colors.amber }}>{formatINR(p.total)} · qty {p.qty}</Text>
            </Card>
          ))
        )}

        <Text style={[styles.h, { marginTop: 20 }]}>Dead stock (90 days no sale)</Text>
        {dead.length === 0 ? (
          <Card><Text style={{ color: colors.textMuted }}>None</Text></Card>
        ) : (
          dead.slice(0, 15).map((d) => (
            <Card key={d.id} style={{ marginBottom: 8 }}>
              <Text style={{ color: colors.text, fontWeight: '700' }}>{d.name}</Text>
              <Text style={{ color: colors.textMuted }}>Qty {d.qty} · last sold {d.last_sold_at ? new Date(d.last_sold_at).toLocaleDateString('en-IN') : 'never'}</Text>
            </Card>
          ))
        )}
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
  h: { color: colors.text, fontWeight: '800', fontSize: 16, marginBottom: 8 },
});
