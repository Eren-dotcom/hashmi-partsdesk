import React, { useCallback, useState } from 'react';
import { View, Text, StyleSheet, FlatList, Pressable, Modal, ScrollView } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect, useNavigation } from '@react-navigation/native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useApp } from '../context/AppContext';
import { colors, radius, spacing } from '../lib/theme';
import { formatINR } from '../lib/utils';
import { EmptyState, GradientButton, Input, KA, OutlineButton, Card } from '../components/ui';
import { Supplier } from '../lib/types';

export default function SuppliersScreen() {
  const nav = useNavigation<any>();
  const { repo, showToast } = useApp();
  const [list, setList] = useState<Supplier[]>([]);
  const [modal, setModal] = useState(false);
  const [detail, setDetail] = useState<Supplier | null>(null);
  const [form, setForm] = useState({ name: '', phone: '', address: '', gstin: '', notes: '' });
  const [pay, setPay] = useState('');

  const load = useCallback(async () => setList(await repo.getSuppliers()), [repo]);
  useFocusEffect(useCallback(() => { load(); }, [load]));

  const save = async () => {
    if (!form.name.trim()) return showToast('Name required', 'error');
    await repo.upsertSupplier(form as any);
    setModal(false);
    setForm({ name: '', phone: '', address: '', gstin: '', notes: '' });
    load();
    showToast('Supplier saved', 'success');
  };

  const paySupplier = async () => {
    if (!detail) return;
    const amt = Number(pay);
    if (!amt) return showToast('Enter amount', 'error');
    await repo.addSupplierPayment(detail.id, amt);
    setPay('');
    const updated = (await repo.getSuppliers()).find((s) => s.id === detail.id);
    setDetail(updated || null);
    load();
    showToast('Payment recorded', 'success');
  };

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <View style={styles.header}>
        <Pressable onPress={() => nav.goBack()}><Ionicons name="arrow-back" size={24} color={colors.text} /></Pressable>
        <Text style={styles.title}>Suppliers</Text>
        <Pressable onPress={() => setModal(true)}><Ionicons name="add" size={26} color={colors.amber} /></Pressable>
      </View>
      <FlatList
        data={list}
        keyExtractor={(s) => String(s.id)}
        contentContainerStyle={{ padding: 16 }}
        ListEmptyComponent={<EmptyState icon="business-outline" title="No suppliers" subtitle="Add suppliers for POs and payables." actionLabel="Add supplier" onAction={() => setModal(true)} />}
        renderItem={({ item }) => (
          <Pressable onPress={() => setDetail(item)} style={styles.row}>
            <View style={{ flex: 1 }}>
              <Text style={styles.name}>{item.name}</Text>
              <Text style={styles.meta}>{item.phone || '—'}</Text>
            </View>
            <Text style={{ color: item.payable > 0 ? colors.warning : colors.green, fontWeight: '900' }}>{formatINR(item.payable)}</Text>
          </Pressable>
        )}
      />

      <Modal visible={modal} animationType="slide" onRequestClose={() => setModal(false)}>
        <SafeAreaView style={{ flex: 1, backgroundColor: colors.bg }}>
          <View style={styles.header}>
            <Pressable onPress={() => setModal(false)}><Ionicons name="close" size={24} color={colors.text} /></Pressable>
            <Text style={styles.title}>Add supplier</Text>
            <View style={{ width: 24 }} />
          </View>
          <KA>
            <ScrollView contentContainerStyle={{ padding: 16 }}>
              <Input label="Name" value={form.name} onChangeText={(t) => setForm({ ...form, name: t })} />
              <Input label="Phone" value={form.phone} onChangeText={(t) => setForm({ ...form, phone: t })} keyboardType="phone-pad" />
              <Input label="Address" value={form.address} onChangeText={(t) => setForm({ ...form, address: t })} />
              <Input label="GSTIN" value={form.gstin} onChangeText={(t) => setForm({ ...form, gstin: t })} />
              <Input label="Notes" value={form.notes} onChangeText={(t) => setForm({ ...form, notes: t })} />
              <GradientButton title="Save" onPress={save} />
            </ScrollView>
          </KA>
        </SafeAreaView>
      </Modal>

      <Modal visible={!!detail} animationType="slide" onRequestClose={() => setDetail(null)}>
        <SafeAreaView style={{ flex: 1, backgroundColor: colors.bg }}>
          <View style={styles.header}>
            <Pressable onPress={() => setDetail(null)}><Ionicons name="close" size={24} color={colors.text} /></Pressable>
            <Text style={styles.title}>{detail?.name}</Text>
            <View style={{ width: 24 }} />
          </View>
          {detail ? (
            <ScrollView contentContainerStyle={{ padding: 16 }}>
              <Card>
                <Text style={{ color: colors.textMuted }}>Payable</Text>
                <Text style={{ color: colors.warning, fontSize: 28, fontWeight: '900' }}>{formatINR(detail.payable)}</Text>
                <Text style={{ color: colors.textSecondary }}>{detail.phone}</Text>
              </Card>
              <Input label="Payment amount" value={pay} onChangeText={setPay} keyboardType="decimal-pad" />
              <GradientButton title="Record supplier payment" onPress={paySupplier} />
              <OutlineButton title="Create PO" onPress={() => { setDetail(null); nav.navigate('PurchaseOrders', { supplierId: detail.id, supplierName: detail.name }); }} style={{ marginTop: 12 }} />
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
