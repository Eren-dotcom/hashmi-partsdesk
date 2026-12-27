import React, { useCallback, useState } from 'react';
import { View, Text, StyleSheet, FlatList, Pressable, Modal, ScrollView } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect, useNavigation, useRoute } from '@react-navigation/native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useApp } from '../context/AppContext';
import { colors, radius, spacing } from '../lib/theme';
import { formatINR, safeNum } from '../lib/utils';
import { Card, Chip, EmptyState, GradientButton, Input, OutlineButton, KA } from '../components/ui';
import { Item, ReturnRecord } from '../lib/types';

export default function ReturnsScreen() {
  const nav = useNavigation<any>();
  const route = useRoute<any>();
  const { repo, showToast, refreshStats, setScanContext } = useApp();
  const [list, setList] = useState<ReturnRecord[]>([]);
  const [warranty, setWarranty] = useState<ReturnRecord[]>([]);
  const [modal, setModal] = useState(false);
  const [type, setType] = useState<'Return' | 'Exchange' | 'Warranty'>('Return');
  const [itemName, setItemName] = useState('');
  const [itemId, setItemId] = useState<number | null>(null);
  const [qty, setQty] = useState('1');
  const [amount, setAmount] = useState('0');
  const [reason, setReason] = useState('');
  const [restock, setRestock] = useState(true);
  const [warrantyExpiry, setWarrantyExpiry] = useState('');
  const [items, setItems] = useState<Item[]>([]);
  const [picker, setPicker] = useState(false);
  const [customerId, setCustomerId] = useState<number | null>(route.params?.customerId ?? null);
  const [invoiceId, setInvoiceId] = useState<number | null>(route.params?.invoiceId ?? null);

  const load = useCallback(async () => {
    setList(await repo.getReturns());
    setWarranty(await repo.getWarrantyAlerts());
  }, [repo]);
  useFocusEffect(useCallback(() => { load(); }, [load]));

  useFocusEffect(
    useCallback(() => {
      const sid = route.params?.scannedItemId;
      if (sid) {
        repo.getItem(sid).then((it) => {
          if (it) {
            setItemId(it.id);
            setItemName(it.name);
            setAmount(String(it.selling_price));
            if (route.params?.mode === 'warranty') {
              setType('Warranty');
              if (it.warranty_months) {
                const d = new Date(); d.setMonth(d.getMonth() + it.warranty_months);
                setWarrantyExpiry(d.toISOString().slice(0, 10));
              }
            }
            setModal(true);
          }
        });
      }
    }, [route.params?.bump])
  );

  const save = async () => {
    if (!itemName.trim()) return showToast('Item required', 'error');
    const res = await repo.createReturn({
      type,
      item_id: itemId,
      item_name: itemName,
      qty: safeNum(qty, 1),
      amount: safeNum(amount),
      reason,
      restock,
      customer_id: customerId,
      invoice_id: invoiceId,
      warranty_expiry: type === 'Warranty' ? warrantyExpiry || null : null,
    });
    if (!res.ok) return showToast(res.error, 'error');
    showToast(`${type} saved`, 'success');
    setModal(false);
    await refreshStats();
    load();
  };

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <View style={styles.header}>
        <Pressable onPress={() => nav.goBack()}><Ionicons name="arrow-back" size={24} color={colors.text} /></Pressable>
        <Text style={styles.title}>Returns / Warranty</Text>
        <Pressable onPress={() => { setType('Warranty'); setScanContext({ mode: 'warranty', title: 'Scan for warranty', returnTo: 'Returns' }); nav.navigate('ScanModal'); }}>
          <Ionicons name="qr-code-outline" size={22} color={colors.amber} />
        </Pressable>
        <Pressable onPress={() => setModal(true)}><Ionicons name="add" size={26} color={colors.amber} /></Pressable>
      </View>

      {warranty.length > 0 ? (
        <Card style={{ marginHorizontal: 16, marginBottom: 8, borderColor: colors.warning + '55' }}>
          <Text style={{ color: colors.warning, fontWeight: '800' }}>Warranty alerts (30 days)</Text>
          {warranty.slice(0, 3).map((w) => (
            <Text key={w.id} style={{ color: colors.textSecondary, marginTop: 4 }}>{w.item_name} · exp {w.warranty_expiry?.slice(0, 10)}</Text>
          ))}
        </Card>
      ) : null}

      <FlatList
        data={list}
        keyExtractor={(r) => String(r.id)}
        contentContainerStyle={{ padding: 16 }}
        ListEmptyComponent={<EmptyState icon="return-down-back-outline" title="No returns" subtitle="Process return (restock + credit), exchange or warranty." actionLabel="New return" onAction={() => setModal(true)} />}
        renderItem={({ item }) => (
          <Card style={{ marginBottom: 8 }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
              <Text style={{ color: colors.amber, fontWeight: '800' }}>{item.type}</Text>
              <Text style={{ color: colors.textMuted, fontSize: 11 }}>{new Date(item.created_at).toLocaleDateString('en-IN')}</Text>
            </View>
            <Text style={{ color: colors.text, fontWeight: '700', marginTop: 4 }}>{item.item_name}</Text>
            <Text style={{ color: colors.textSecondary }}>Qty {item.qty} · {formatINR(item.amount)} · {item.restock ? 'Restocked' : 'No restock'}</Text>
            {item.reason ? <Text style={{ color: colors.textMuted, marginTop: 4 }}>{item.reason}</Text> : null}
          </Card>
        )}
      />

      <Modal visible={modal} animationType="slide" onRequestClose={() => setModal(false)}>
        <SafeAreaView style={{ flex: 1, backgroundColor: colors.bg }}>
          <View style={styles.header}>
            <Pressable onPress={() => setModal(false)}><Ionicons name="close" size={24} color={colors.text} /></Pressable>
            <Text style={styles.title}>New {type}</Text>
            <Pressable onPress={() => { setScanContext({ mode: 'return', title: 'Scan return item', returnTo: 'Returns' }); nav.navigate('ScanModal'); }}>
              <Ionicons name="qr-code-outline" size={22} color={colors.amber} />
            </Pressable>
          </View>
          <KA>
            <ScrollView contentContainerStyle={{ padding: 16 }}>
              <View style={{ flexDirection: 'row', marginBottom: 12 }}>
                {(['Return', 'Exchange', 'Warranty'] as const).map((t) => (
                  <Chip key={t} label={t} active={type === t} onPress={() => setType(t)} />
                ))}
              </View>
              <OutlineButton title={itemName || 'Pick / scan item'} onPress={async () => { setItems(await repo.getItems()); setPicker(true); }} />
              <Input label="Item name" value={itemName} onChangeText={setItemName} />
              <Input label="Qty" value={qty} onChangeText={setQty} keyboardType="decimal-pad" />
              <Input label="Amount / refund" value={amount} onChangeText={setAmount} keyboardType="decimal-pad" />
              <Input label="Reason" value={reason} onChangeText={setReason} />
              {type === 'Warranty' ? (
                <Input label="Warranty expiry YYYY-MM-DD" value={warrantyExpiry} onChangeText={setWarrantyExpiry} placeholder="2027-12-31" />
              ) : null}
              <Pressable onPress={() => setRestock((v) => !v)} style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 16 }}>
                <Ionicons name={restock ? 'checkbox' : 'square-outline'} size={22} color={colors.amber} />
                <Text style={{ color: colors.textSecondary }}>Restock into inventory</Text>
              </Pressable>
              <GradientButton title="Save" onPress={save} />
            </ScrollView>
          </KA>

          <Modal visible={picker} animationType="slide" onRequestClose={() => setPicker(false)}>
            <SafeAreaView style={{ flex: 1, backgroundColor: colors.bg }}>
              <View style={styles.header}>
                <Pressable onPress={() => setPicker(false)}><Ionicons name="close" size={24} color={colors.text} /></Pressable>
                <Text style={styles.title}>Pick item</Text>
                <View style={{ width: 24 }} />
              </View>
              <FlatList data={items} keyExtractor={(i) => String(i.id)} contentContainerStyle={{ padding: 16 }}
                renderItem={({ item }) => (
                  <Pressable onPress={() => { setItemId(item.id); setItemName(item.name); setAmount(String(item.selling_price)); setPicker(false); }} style={styles.row}>
                    <Text style={{ color: colors.text, fontWeight: '700' }}>{item.name}</Text>
                  </Pressable>
                )} />
            </SafeAreaView>
          </Modal>
        </SafeAreaView>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.bg },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: spacing.lg, paddingTop: 14, paddingBottom: 10 },
  title: { color: colors.text, fontSize: 18, fontWeight: '800' },
  row: { backgroundColor: colors.card, borderRadius: radius.md, padding: 14, marginBottom: 8, borderWidth: 1, borderColor: colors.cardBorder },
});
