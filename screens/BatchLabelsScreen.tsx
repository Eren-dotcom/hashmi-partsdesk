import React, { useCallback, useState } from 'react';
import { View, Text, StyleSheet, FlatList, Pressable } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect, useNavigation, useRoute } from '@react-navigation/native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useApp } from '../context/AppContext';
import { colors, radius, spacing } from '../lib/theme';
import { buildLabelSheetHtml, makeQrDataUrl, shareHtmlPdf } from '../lib/pdf';
import { Chip, EmptyState, GradientButton, OutlineButton } from '../components/ui';
import { Item } from '../lib/types';

export default function BatchLabelsScreen() {
  const nav = useNavigation<any>();
  const route = useRoute<any>();
  const { repo, categories, showToast, setScanContext } = useApp();
  const [items, setItems] = useState<Item[]>([]);
  const [selected, setSelected] = useState<Record<number, boolean>>({});
  const [categoryId, setCategoryId] = useState<number | null>(null);

  const load = useCallback(async () => {
    setItems(await repo.getItems({ categoryId: categoryId || undefined }));
  }, [repo, categoryId]);
  useFocusEffect(useCallback(() => { load(); }, [load]));
  useFocusEffect(useCallback(() => {
    const sid = route.params?.scannedItemId;
    if (sid) {
      setSelected((s) => ({ ...s, [sid]: true }));
      showToast('Scanned item selected for label', 'success');
    } else if (route.params?.bump && route.params?.scannedCode) {
      showToast(`Unknown code ${route.params.scannedCode}`, 'error');
    }
  }, [route.params?.bump]));

  const toggle = (id: number) => setSelected((s) => ({ ...s, [id]: !s[id] }));
  const selectedItems = items.filter((i) => selected[i.id]);

  const print = async (shelfMode = false) => {
    const list = selectedItems.length ? selectedItems : items.slice(0, 30);
    if (!list.length) return showToast('No items', 'error');
    const withQr = [];
    for (const it of list) {
      const payload = JSON.stringify({ sku: it.sku, name: it.name, barcode: it.barcode || it.sku });
      const qr = shelfMode ? '' : await makeQrDataUrl(payload);
      withQr.push({
        name: it.name,
        sku: it.sku,
        selling_price: it.selling_price,
        rack: it.rack,
        shelf: it.shelf,
        bin: it.bin,
        qrDataUrl: qr,
      });
    }
    const html = buildLabelSheetHtml(withQr, { shelfMode });
    await shareHtmlPdf(html, shelfMode ? 'Shelf-Labels' : 'QR-Labels');
    showToast('Label sheet ready', 'success');
  };

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <View style={styles.header}>
        <Pressable onPress={() => nav.goBack()}><Ionicons name="arrow-back" size={24} color={colors.text} /></Pressable>
        <Text style={styles.title}>Batch QR labels</Text>
        <Pressable onPress={() => { setScanContext({ mode: 'label', title: 'Scan to select label', returnTo: 'BatchLabels' }); nav.navigate('ScanModal'); }}>
          <Ionicons name="qr-code-outline" size={22} color={colors.amber} />
        </Pressable>
      </View>

      <FlatList
        horizontal
        data={[{ id: 0, name: 'All' } as any, ...categories]}
        keyExtractor={(c) => String(c.id)}
        style={{ maxHeight: 48 }}
        contentContainerStyle={{ paddingHorizontal: 16 }}
        renderItem={({ item: c }) => (
          <Chip label={c.name} active={(c.id === 0 && !categoryId) || c.id === categoryId} onPress={() => setCategoryId(c.id === 0 ? null : c.id)} />
        )}
      />

      <FlatList
        data={items}
        keyExtractor={(i) => String(i.id)}
        contentContainerStyle={{ padding: 16, paddingBottom: 120 }}
        ListEmptyComponent={<EmptyState icon="pricetag-outline" title="No items to label" subtitle="Add inventory first." />}
        renderItem={({ item }) => (
          <Pressable onPress={() => toggle(item.id)} style={[styles.row, selected[item.id] && styles.on]}>
            <Ionicons name={selected[item.id] ? 'checkbox' : 'square-outline'} size={22} color={colors.amber} />
            <View style={{ flex: 1 }}>
              <Text style={styles.name}>{item.name}</Text>
              <Text style={styles.meta}>{item.sku} · {item.rack || '—'}·{item.shelf || '—'}·{item.bin || '—'}</Text>
            </View>
          </Pressable>
        )}
      />

      <View style={styles.footer}>
        <Text style={{ color: colors.textMuted, marginBottom: 8 }}>{selectedItems.length || 'All visible'} selected</Text>
        <GradientButton title="Print QR label sheet" onPress={() => print(false)} icon="qr-code" />
        <OutlineButton title="Print shelf labels" onPress={() => print(true)} style={{ marginTop: 8 }} icon="file-tray-stacked-outline" />
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.bg },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: spacing.lg, paddingTop: 14, paddingBottom: 10 },
  title: { color: colors.text, fontSize: 18, fontWeight: '800' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: colors.card, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.cardBorder, padding: 12, marginBottom: 8 },
  on: { borderColor: colors.amber },
  name: { color: colors.text, fontWeight: '700' },
  meta: { color: colors.textMuted, fontSize: 11 },
  footer: { position: 'absolute', left: 16, right: 16, bottom: 16, backgroundColor: colors.bgElevated, padding: 12, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.cardBorder },
});
