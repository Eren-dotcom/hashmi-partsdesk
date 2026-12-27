import React, { useCallback, useState } from 'react';
import { View, Text, StyleSheet, FlatList, Pressable, Linking, Share } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect, useNavigation, useRoute } from '@react-navigation/native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useApp } from '../context/AppContext';
import { colors, radius, spacing } from '../lib/theme';
import { formatQty, locationLabel } from '../lib/utils';
import { EmptyState, GradientButton, OutlineButton, Card } from '../components/ui';
import { Item, Supplier } from '../lib/types';

export default function LowStockScreen() {
  const nav = useNavigation<any>();
  const route = useRoute<any>();
  const { repo, showToast, settings, setScanContext } = useApp();
  const [items, setItems] = useState<Item[]>([]);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);

  const load = useCallback(async () => {
    setItems(await repo.getLowStockItems());
    setSuppliers(await repo.getSuppliers());
  }, [repo]);
  useFocusEffect(useCallback(() => { load(); }, [load]));
  useFocusEffect(useCallback(() => {
    const sid = route.params?.scannedItemId;
    if (sid) {
      repo.getItem(sid).then((it) => {
        if (!it) return;
        setItems((xs) => (xs.find((x) => x.id === it.id) ? xs : [it, ...xs]));
        showToast(`${it.name} added to reorder list`, 'success');
      });
    }
  }, [route.params?.bump]));

  const reorderMsg = () => {
    const lines = items.map((i) => `• ${i.name} (${i.sku}) — stock ${i.qty}, reorder at ${i.reorder_point}`).join('\n');
    return `Low stock reorder from ${settings?.shop_name || 'Hashmi'}:\n\n${lines || 'No items'}\n\nPlease confirm availability & rates.`;
  };

  const shareReorder = async () => {
    const msg = reorderMsg();
    const supplier = suppliers[0];
    const phone = (supplier?.phone || '').replace(/\D/g, '');
    const url = phone ? `https://wa.me/91${phone}?text=${encodeURIComponent(msg)}` : null;
    try {
      if (url) await Linking.openURL(url);
      else await Share.share({ message: msg });
    } catch {
      await Share.share({ message: msg });
    }
  };

  const createPO = async () => {
    if (!items.length) return;
    const id = await repo.createPO({
      supplier_id: suppliers[0]?.id ?? null,
      supplier_name: suppliers[0]?.name || 'Supplier',
      notes: 'Auto from low stock',
      items: items.map((i) => ({
        item_id: i.id,
        name: i.name,
        sku: i.sku,
        qty_ordered: Math.max(1, i.reorder_point * 2 - i.qty),
        rate: i.purchase_price,
      })),
    });
    showToast('PO created from low stock', 'success');
    nav.navigate('PurchaseOrders');
  };

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <View style={styles.header}>
        <Pressable onPress={() => nav.goBack()}><Ionicons name="arrow-back" size={24} color={colors.text} /></Pressable>
        <Text style={styles.title}>Low stock</Text>
        <Pressable onPress={() => { setScanContext({ mode: 'reorder', title: 'Scan to reorder', returnTo: 'LowStock' }); nav.navigate('ScanModal'); }}>
          <Ionicons name="qr-code-outline" size={22} color={colors.amber} />
        </Pressable>
      </View>
      <FlatList
        data={items}
        keyExtractor={(i) => String(i.id)}
        contentContainerStyle={{ padding: 16, paddingBottom: 120 }}
        ListEmptyComponent={<EmptyState icon="checkmark-circle-outline" title="All stocked up" subtitle="No items at or below reorder point." />}
        renderItem={({ item }) => (
          <Pressable onPress={() => nav.navigate('ItemDetail', { id: item.id })} style={styles.row}>
            <View style={{ flex: 1 }}>
              <Text style={styles.name}>{item.name}</Text>
              <Text style={styles.meta}>{item.sku} · {locationLabel(item.rack, item.shelf, item.bin)}</Text>
            </View>
            <Text style={{ color: colors.warning, fontWeight: '900', fontSize: 18 }}>{formatQty(item.qty)}</Text>
          </Pressable>
        )}
      />
      {items.length > 0 ? (
        <View style={styles.footer}>
          <GradientButton title="WhatsApp reorder" onPress={shareReorder} icon="logo-whatsapp" colors={['#22C55E', '#16A34A']} />
          <OutlineButton title="Create PO from list" onPress={createPO} style={{ marginTop: 8 }} icon="cart" />
        </View>
      ) : null}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.bg },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: spacing.lg, paddingTop: 14, paddingBottom: 10 },
  title: { color: colors.text, fontSize: 18, fontWeight: '800' },
  row: { flexDirection: 'row', alignItems: 'center', backgroundColor: colors.card, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.cardBorder, padding: 14, marginBottom: 8 },
  name: { color: colors.text, fontWeight: '800' },
  meta: { color: colors.textMuted, fontSize: 11, marginTop: 2 },
  footer: { position: 'absolute', left: 16, right: 16, bottom: 16 },
});
