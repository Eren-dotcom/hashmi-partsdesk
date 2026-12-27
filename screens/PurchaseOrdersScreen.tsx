import React, { useCallback, useState } from 'react';
import { View, Text, StyleSheet, FlatList, Pressable, Modal, ScrollView } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect, useNavigation, useRoute } from '@react-navigation/native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useApp } from '../context/AppContext';
import { colors, radius, spacing } from '../lib/theme';
import { formatINR, safeNum } from '../lib/utils';
import { Badge, Card, EmptyState, GradientButton, Input, OutlineButton, Stepper, KA, Chip } from '../components/ui';
import { Item, PurchaseOrder, POItem, Supplier } from '../lib/types';

export default function PurchaseOrdersScreen() {
  const nav = useNavigation<any>();
  const route = useRoute<any>();
  const { repo, showToast, refreshStats, setScanContext } = useApp();
  const [list, setList] = useState<PurchaseOrder[]>([]);
  const [create, setCreate] = useState(false);
  const [detail, setDetail] = useState<{ po: PurchaseOrder; items: POItem[] } | null>(null);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [supplierId, setSupplierId] = useState<number | null>(route.params?.supplierId ?? null);
  const [supplierName, setSupplierName] = useState(route.params?.supplierName || '');
  const [lines, setLines] = useState<Array<{ item_id?: number; name: string; sku: string; qty: number; rate: number }>>([]);
  const [itemPicker, setItemPicker] = useState(false);
  const [items, setItems] = useState<Item[]>([]);
  const [recvQty, setRecvQty] = useState<Record<number, number>>({});

  const load = useCallback(async () => {
    setList(await repo.getPOs());
    setSuppliers(await repo.getSuppliers());
  }, [repo]);
  useFocusEffect(useCallback(() => { load(); }, [load]));

  useFocusEffect(
    useCallback(() => {
      const sid = route.params?.scannedItemId;
      if (sid && route.params?.mode === 'receive' && detail) {
        const line = detail.items.find((i) => i.item_id === sid);
        if (line) {
          setRecvQty((m) => ({ ...m, [line.id]: Math.min(line.qty_ordered - line.qty_received, (m[line.id] || 0) + 1) }));
          showToast(`+1 receive ${line.name}`, 'success');
        } else {
          showToast('Scanned item is not on this PO', 'error');
        }
        return;
      }
      if (sid && create) {
        repo.getItem(sid).then((it) => {
          if (it) addLine(it);
        });
      }
    }, [route.params?.bump, create, detail])
  );

  const addLine = (it: Item) => {
    setLines((prev) => {
      if (prev.find((p) => p.item_id === it.id)) return prev.map((p) => p.item_id === it.id ? { ...p, qty: p.qty + 1 } : p);
      return [...prev, { item_id: it.id, name: it.name, sku: it.sku, qty: 1, rate: it.purchase_price || it.selling_price }];
    });
    setItemPicker(false);
  };

  const savePO = async () => {
    if (!lines.length) return showToast('Add lines', 'error');
    const id = await repo.createPO({
      supplier_id: supplierId,
      supplier_name: supplierName || 'Supplier',
      items: lines.map((l) => ({ item_id: l.item_id, name: l.name, sku: l.sku, qty_ordered: l.qty, rate: l.rate })),
    });
    setCreate(false);
    setLines([]);
    showToast('PO created', 'success');
    load();
    const d = await repo.getPO(id);
    setDetail(d);
  };

  const openDetail = async (id: number) => {
    const d = await repo.getPO(id);
    setDetail(d);
    if (d) {
      const map: Record<number, number> = {};
      d.items.forEach((i) => { map[i.id] = Math.max(0, i.qty_ordered - i.qty_received); });
      setRecvQty(map);
    }
  };

  const receive = async () => {
    if (!detail) return;
    const receives = Object.entries(recvQty).map(([id, qty]) => ({ po_item_id: Number(id), qty: safeNum(qty) }));
    const res = await repo.receivePO(detail.po.id, receives);
    if (!res.ok) showToast(res.error, 'error');
    else {
      showToast('Stock received', 'success');
      await refreshStats();
      openDetail(detail.po.id);
      load();
    }
  };

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <View style={styles.header}>
        <Pressable onPress={() => nav.goBack()}><Ionicons name="arrow-back" size={24} color={colors.text} /></Pressable>
        <Text style={styles.title}>Purchase Orders</Text>
        <Pressable onPress={() => setCreate(true)}><Ionicons name="add" size={26} color={colors.amber} /></Pressable>
      </View>

      <FlatList
        data={list}
        keyExtractor={(p) => String(p.id)}
        contentContainerStyle={{ padding: 16 }}
        ListEmptyComponent={<EmptyState icon="cart-outline" title="No purchase orders" subtitle="Create PO, then receive to increase stock." actionLabel="Create PO" onAction={() => setCreate(true)} />}
        renderItem={({ item }) => (
          <Pressable onPress={() => openDetail(item.id)} style={styles.row}>
            <View style={{ flex: 1 }}>
              <Text style={styles.name}>{item.po_no}</Text>
              <Text style={styles.meta}>{item.supplier_name} · {formatINR(item.total)}</Text>
            </View>
            <Badge text={item.status} color={item.status === 'Received' ? colors.green : item.status === 'Partial' ? colors.warning : colors.blue} />
          </Pressable>
        )}
      />

      <Modal visible={create} animationType="slide" onRequestClose={() => setCreate(false)}>
        <SafeAreaView style={{ flex: 1, backgroundColor: colors.bg }}>
          <View style={styles.header}>
            <Pressable onPress={() => setCreate(false)}><Ionicons name="close" size={24} color={colors.text} /></Pressable>
            <Text style={styles.title}>New PO</Text>
            <Pressable onPress={() => { setScanContext({ mode: 'po', title: 'Scan for PO', returnTo: 'PurchaseOrders' }); nav.navigate('ScanModal'); }}>
              <Ionicons name="qr-code-outline" size={22} color={colors.amber} />
            </Pressable>
          </View>
          <KA>
            <ScrollView contentContainerStyle={{ padding: 16 }}>
              <Text style={{ color: colors.textMuted, marginBottom: 8 }}>Supplier</Text>
              <ScrollView horizontal style={{ marginBottom: 12 }}>
                {suppliers.map((s) => (
                  <Chip key={s.id} label={s.name} active={supplierId === s.id} onPress={() => { setSupplierId(s.id); setSupplierName(s.name); }} />
                ))}
              </ScrollView>
              <Input label="Supplier name" value={supplierName} onChangeText={setSupplierName} />
              {lines.map((l, idx) => (
                <Card key={idx} style={{ marginBottom: 8 }}>
                  <Text style={{ color: colors.text, fontWeight: '700' }}>{l.name}</Text>
                  <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: 8, gap: 8 }}>
                    <Stepper value={l.qty} onChange={(n) => setLines((xs) => xs.map((x, i) => i === idx ? { ...x, qty: n } : x))} />
                    <Input value={String(l.rate)} onChangeText={(t) => setLines((xs) => xs.map((x, i) => i === idx ? { ...x, rate: safeNum(t) } : x))} keyboardType="decimal-pad" containerStyle={{ flex: 1, marginBottom: 0 }} />
                  </View>
                </Card>
              ))}
              <OutlineButton title="Add item" icon="add" onPress={async () => { setItems(await repo.getItems()); setItemPicker(true); }} />
              <GradientButton title="Create PO" onPress={savePO} style={{ marginTop: 12 }} />
            </ScrollView>
          </KA>

          <Modal visible={itemPicker} animationType="slide" onRequestClose={() => setItemPicker(false)}>
            <SafeAreaView style={{ flex: 1, backgroundColor: colors.bg }}>
              <View style={styles.header}>
                <Pressable onPress={() => setItemPicker(false)}><Ionicons name="close" size={24} color={colors.text} /></Pressable>
                <Text style={styles.title}>Pick item</Text>
                <View style={{ width: 24 }} />
              </View>
              <FlatList data={items} keyExtractor={(i) => String(i.id)} contentContainerStyle={{ padding: 16 }}
                renderItem={({ item }) => (
                  <Pressable onPress={() => addLine(item)} style={styles.row}>
                    <Text style={styles.name}>{item.name}</Text>
                    <Text style={{ color: colors.amber }}>{formatINR(item.purchase_price)}</Text>
                  </Pressable>
                )} />
            </SafeAreaView>
          </Modal>
        </SafeAreaView>
      </Modal>

      <Modal visible={!!detail} animationType="slide" onRequestClose={() => setDetail(null)}>
        <SafeAreaView style={{ flex: 1, backgroundColor: colors.bg }}>
          <View style={styles.header}>
            <Pressable onPress={() => setDetail(null)}><Ionicons name="close" size={24} color={colors.text} /></Pressable>
            <Text style={styles.title}>{detail?.po.po_no}</Text>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
              <Pressable onPress={() => { setScanContext({ mode: 'receive', title: 'Scan to receive', returnTo: 'PurchaseOrders' }); nav.navigate('ScanModal'); }}>
                <Ionicons name="qr-code-outline" size={22} color={colors.amber} />
              </Pressable>
              <Badge text={detail?.po.status || ''} color={colors.amber} />
            </View>
          </View>
          {detail ? (
            <ScrollView contentContainerStyle={{ padding: 16 }}>
              <Text style={{ color: colors.textSecondary, marginBottom: 12 }}>{detail.po.supplier_name}</Text>
              {detail.items.map((it) => (
                <Card key={it.id} style={{ marginBottom: 8 }}>
                  <Text style={{ color: colors.text, fontWeight: '700' }}>{it.name}</Text>
                  <Text style={{ color: colors.textMuted }}>Ordered {it.qty_ordered} · Received {it.qty_received} · {formatINR(it.rate)}</Text>
                  {detail.po.status !== 'Received' ? (
                    <View style={{ marginTop: 8, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                      <Text style={{ color: colors.textSecondary }}>Receive qty</Text>
                      <Stepper value={recvQty[it.id] || 0} onChange={(n) => setRecvQty((m) => ({ ...m, [it.id]: n }))} min={0} />
                    </View>
                  ) : null}
                </Card>
              ))}
              {detail.po.status !== 'Received' ? (
                <GradientButton title="Receive stock" onPress={receive} icon="download" />
              ) : null}
            </ScrollView>
          ) : null}
        </SafeAreaView>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.bg },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: spacing.lg, paddingTop: 14, paddingBottom: 10 },
  title: { color: colors.text, fontSize: 18, fontWeight: '800' },
  row: { flexDirection: 'row', alignItems: 'center', backgroundColor: colors.card, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.cardBorder, padding: 14, marginBottom: 10 },
  name: { color: colors.text, fontWeight: '800' },
  meta: { color: colors.textMuted, fontSize: 12, marginTop: 2 },
});
