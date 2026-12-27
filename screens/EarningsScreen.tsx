import React, { useCallback, useMemo, useState } from 'react';
import { View, Text, StyleSheet, ScrollView, Pressable, Dimensions } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect, useNavigation } from '@react-navigation/native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useApp } from '../context/AppContext';
import { colors, radius, spacing } from '../lib/theme';
import { addDays, formatINR, pctChange, startOfDay, startOfMonth, startOfYear, endOfDay } from '../lib/utils';
import { buildEarningsHtml, shareHtmlPdf } from '../lib/pdf';
import { Card, Chip, EmptyState, GradientButton, OutlineButton, Input } from '../components/ui';

type Tab = 'today' | 'yesterday' | 'last7' | 'month' | 'lastMonth' | 'year' | 'custom';

export default function EarningsScreen() {
  const nav = useNavigation<any>();
  const { repo, isOwner, showToast, settings } = useApp();
  const [tab, setTab] = useState<Tab>('today');
  const [data, setData] = useState<any>(null);
  const [prev, setPrev] = useState<any>(null);
  const [customFrom, setCustomFrom] = useState('');
  const [customTo, setCustomTo] = useState('');
  const [selectedBar, setSelectedBar] = useState<{ date: string; amount: number } | null>(null);

  const range = useMemo(() => {
    const now = new Date();
    switch (tab) {
      case 'today':
        return { from: startOfDay(now), to: endOfDay(now), label: 'Today', prevFrom: startOfDay(addDays(now, -1)), prevTo: endOfDay(addDays(now, -1)) };
      case 'yesterday': {
        const y = addDays(now, -1);
        return { from: startOfDay(y), to: endOfDay(y), label: 'Yesterday', prevFrom: startOfDay(addDays(now, -2)), prevTo: endOfDay(addDays(now, -2)) };
      }
      case 'last7':
        return { from: startOfDay(addDays(now, -6)), to: endOfDay(now), label: 'Last 7 days', prevFrom: startOfDay(addDays(now, -13)), prevTo: endOfDay(addDays(now, -7)) };
      case 'month':
        return { from: startOfMonth(now), to: endOfDay(now), label: 'This Month', prevFrom: startOfMonth(new Date(now.getFullYear(), now.getMonth() - 1, 1)), prevTo: endOfDay(new Date(now.getFullYear(), now.getMonth(), 0)) };
      case 'lastMonth': {
        const from = startOfMonth(new Date(now.getFullYear(), now.getMonth() - 1, 1));
        const to = endOfDay(new Date(now.getFullYear(), now.getMonth(), 0));
        return { from, to, label: 'Last Month', prevFrom: startOfMonth(new Date(now.getFullYear(), now.getMonth() - 2, 1)), prevTo: endOfDay(new Date(now.getFullYear(), now.getMonth() - 1, 0)) };
      }
      case 'year':
        return { from: startOfYear(now), to: endOfDay(now), label: 'This Year', prevFrom: startOfYear(new Date(now.getFullYear() - 1, 0, 1)), prevTo: endOfDay(new Date(now.getFullYear() - 1, 11, 31)) };
      case 'custom': {
        const from = customFrom ? startOfDay(new Date(customFrom)) : startOfDay(now);
        const to = customTo ? endOfDay(new Date(customTo)) : endOfDay(now);
        const days = Math.max(1, Math.round((to.getTime() - from.getTime()) / 86400000));
        return { from, to, label: 'Custom', prevFrom: startOfDay(addDays(from, -days)), prevTo: endOfDay(addDays(from, -1)) };
      }
    }
  }, [tab, customFrom, customTo]);

  const load = useCallback(async () => {
    if (!isOwner) return;
    const [cur, p] = await Promise.all([
      repo.getEarnings(range.from, range.to),
      repo.getEarnings(range.prevFrom, range.prevTo),
    ]);
    setData(cur);
    setPrev(p);
    setSelectedBar(null);
  }, [repo, range, isOwner]);

  useFocusEffect(useCallback(() => { load(); }, [load]));

  if (!isOwner) {
    return (
      <SafeAreaView style={styles.safe}>
        <View style={{ padding: 24 }}>
          <Text style={styles.title}>Earnings</Text>
          <EmptyState icon="lock-closed" title="Owner only" subtitle="Staff role cannot view purchase cost, profit or earnings." />
          <OutlineButton title="Back" onPress={() => nav.goBack()} />
        </View>
      </SafeAreaView>
    );
  }

  const salesPct = data && prev ? pctChange(data.sales, prev.sales) : null;
  const earnPct = data && prev ? pctChange(data.netEarning, prev.netEarning) : null;
  const chartData = (() => {
    const daily = data?.daily || [];
    if (tab !== 'year') return daily.slice(-14);
    const byMonth: Record<string, number> = {};
    for (const d of daily) byMonth[d.date.slice(0, 7)] = (byMonth[d.date.slice(0, 7)] || 0) + d.amount;
    return Object.keys(byMonth).sort().map((date) => ({ date, amount: byMonth[date] }));
  })();
  const maxBar = Math.max(1, ...chartData.map((d: any) => d.amount));
  const chartWidth = Dimensions.get('window').width - 64;

  const exportPdf = async () => {
    if (!data) return;
    const html = buildEarningsHtml(range.label, data, settings?.shop_name || 'Hashmi');
    await shareHtmlPdf(html, `Earnings-${range.label}`);
  };

  const exportCsv = async () => {
    if (!data) return;
    const rows = [
      'metric,value',
      `sales,${data.sales}`,
      `net_earning,${data.netEarning}`,
      `cash,${data.cash}`,
      `upi,${data.upi}`,
      `bank,${data.bank}`,
      `udhaar,${data.udhaar}`,
      `gst,${data.gst}`,
      `returns,${data.returns}`,
      `invoices,${data.invoiceCount}`,
      `avg_bill,${data.averageBill}`,
    ];
    try {
      const { Share } = require('react-native');
      await Share.share({ message: rows.join('\n'), title: 'earnings.csv' });
    } catch {
      showToast('CSV ready in share sheet', 'info');
    }
  };

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <View style={styles.header}>
        <Pressable onPress={() => nav.goBack()}><Ionicons name="arrow-back" size={24} color={colors.text} /></Pressable>
        <Text style={styles.title}>Earnings</Text>
        <Pressable onPress={exportPdf}><Ionicons name="share-outline" size={22} color={colors.amber} /></Pressable>
      </View>

      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ maxHeight: 48, paddingLeft: 12 }}>
        {([
          ['today', 'Today'],
          ['yesterday', 'Yesterday'],
          ['last7', 'Last 7'],
          ['month', 'This Month'],
          ['lastMonth', 'Last Month'],
          ['year', 'This Year'],
          ['custom', 'Custom'],
        ] as Array<[Tab, string]>).map(([k, l]) => (
          <Chip key={k} label={l} active={tab === k} onPress={() => setTab(k)} />
        ))}
      </ScrollView>

      <ScrollView contentContainerStyle={{ padding: spacing.lg, paddingBottom: 40 }}>
        {tab === 'custom' ? (
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <View style={{ flex: 1 }}><Input label="From YYYY-MM-DD" value={customFrom} onChangeText={setCustomFrom} placeholder="2026-01-01" /></View>
            <View style={{ flex: 1 }}><Input label="To YYYY-MM-DD" value={customTo} onChangeText={setCustomTo} placeholder="2026-12-31" /></View>
          </View>
        ) : null}

        {!data || (data.invoiceCount === 0 && data.sales === 0) ? (
          <EmptyState icon="trending-up-outline" title="₹0 earnings" subtitle="No sales in this period. Figures stay at zero until real invoices exist." />
        ) : null}

        <Card style={styles.heroCard}>
          <Text style={styles.lbl}>Net earning / profit</Text>
          <Text style={styles.big}>{formatINR(data?.netEarning || 0, 2)}</Text>
          <Pct label="vs previous period" value={earnPct} />
          <Text style={[styles.lbl, { marginTop: 12 }]}>Total sales</Text>
          <Text style={styles.mid}>{formatINR(data?.sales || 0, 2)}</Text>
          <Pct label="vs previous period" value={salesPct} />
        </Card>

        <View style={styles.grid}>
          <Metric label="Cash" value={formatINR(data?.cash || 0)} />
          <Metric label="UPI" value={formatINR(data?.upi || 0)} />
          <Metric label="Bank" value={formatINR(data?.bank || 0)} />
          <Metric label="Pending udhaar" value={formatINR(data?.udhaar || 0)} color={colors.warning} />
          <Metric label="GST collected" value={formatINR(data?.gst || 0)} color={colors.blue} />
          <Metric label="Returns deducted" value={formatINR(data?.returns || 0)} color={colors.red} />
          <Metric label="Invoices" value={String(data?.invoiceCount || 0)} />
          <Metric label="Avg bill" value={formatINR(data?.averageBill || 0)} />
        </View>

        <Text style={styles.section}>Chart · tap bar for amount</Text>
        <Card>
          <View style={styles.chart}>
            {chartData.length === 0 ? (
              <Text style={{ color: colors.textMuted }}>No day-wise data</Text>
            ) : (
              chartData.map((d: any) => {
                const h = Math.max(4, (d.amount / maxBar) * 100);
                const active = selectedBar?.date === d.date;
                return (
                  <Pressable key={d.date} onPress={() => setSelectedBar(d)} style={styles.barWrap}>
                    <View style={[styles.bar, { height: h, backgroundColor: active ? colors.orange : colors.amber }]} />
                    <Text style={styles.barLbl}>{tab === 'year' ? d.date.slice(5) : d.date.slice(8)}</Text>
                  </Pressable>
                );
              })
            )}
          </View>
          {selectedBar ? (
            <Text style={{ color: colors.amber, fontWeight: '800', marginTop: 8, textAlign: 'center' }}>
              {selectedBar.date}: {formatINR(selectedBar.amount, 2)}
            </Text>
          ) : null}
          {data?.daily?.length ? (
            <Text style={{ color: colors.textMuted, marginTop: 8, fontSize: 12 }}>
              Best day: {([...data.daily].sort((a: any, b: any) => b.amount - a.amount)[0]?.date) || '—'}{' '}
              ({formatINR([...data.daily].sort((a: any, b: any) => b.amount - a.amount)[0]?.amount || 0)})
            </Text>
          ) : null}
        </Card>

        <Text style={styles.section}>Top categories</Text>
        {(data?.topCategories || []).map((c: any) => (
          <Card key={c.name} style={styles.topRow}>
            <Text style={{ color: colors.text, flex: 1 }}>{c.name}</Text>
            <Text style={{ color: colors.amber, fontWeight: '800' }}>{formatINR(c.total)}</Text>
          </Card>
        ))}

        <Text style={styles.section}>Top parts</Text>
        {(data?.topParts || []).map((c: any) => (
          <Card key={c.name} style={styles.topRow}>
            <View style={{ flex: 1 }}>
              <Text style={{ color: colors.text }}>{c.name}</Text>
              <Text style={{ color: colors.textMuted, fontSize: 11 }}>Qty {c.qty}</Text>
            </View>
            <Text style={{ color: colors.amber, fontWeight: '800' }}>{formatINR(c.total)}</Text>
          </Card>
        ))}

        <GradientButton title="Export PDF" onPress={exportPdf} style={{ marginTop: 16 }} icon="document-outline" />
        <OutlineButton title="Export CSV" onPress={exportCsv} style={{ marginTop: 10 }} icon="download-outline" />
      </ScrollView>
    </SafeAreaView>
  );
}

function Metric({ label, value, color = colors.text }: { label: string; value: string; color?: string }) {
  return (
    <View style={styles.metric}>
      <Text style={{ color, fontWeight: '900', fontSize: 15 }} numberOfLines={1}>{value}</Text>
      <Text style={{ color: colors.textMuted, fontSize: 11, marginTop: 2 }}>{label}</Text>
    </View>
  );
}

function Pct({ label, value }: { label: string; value: number | null }) {
  if (value === null) {
    return <Text style={{ color: colors.textMuted, fontSize: 12 }}>{label}: n/a (zero base)</Text>;
  }
  const up = value >= 0;
  return (
    <Text style={{ color: up ? colors.green : colors.red, fontSize: 12, fontWeight: '700' }}>
      {label}: {up ? '▲' : '▼'} {Math.abs(value).toFixed(1)}%
    </Text>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.bg },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: spacing.lg, paddingTop: 14, paddingBottom: 10 },
  title: { color: colors.text, fontSize: 18, fontWeight: '800' },
  heroCard: { marginTop: 8, borderColor: colors.amber + '44' },
  lbl: { color: colors.textMuted, fontSize: 12, fontWeight: '700' },
  big: { color: colors.amber, fontSize: 36, fontWeight: '900', marginVertical: 4 },
  mid: { color: colors.text, fontSize: 22, fontWeight: '800' },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 12 },
  metric: {
    width: '48%',
    backgroundColor: colors.card,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.cardBorder,
    padding: 12,
  },
  section: { color: colors.text, fontWeight: '800', marginTop: 18, marginBottom: 8 },
  chart: { flexDirection: 'row', alignItems: 'flex-end', height: 120, gap: 4 },
  barWrap: { flex: 1, alignItems: 'center', justifyContent: 'flex-end', height: 120 },
  bar: { width: '70%', borderRadius: 4, minHeight: 4 },
  barLbl: { color: colors.textMuted, fontSize: 9, marginTop: 4 },
  topRow: { flexDirection: 'row', alignItems: 'center', marginBottom: 8, paddingVertical: 12 },
});
