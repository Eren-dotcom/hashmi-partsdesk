import React, { useCallback, useState } from 'react';
import { View, Text, StyleSheet, FlatList, Pressable, Modal, Linking, Share } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect, useNavigation } from '@react-navigation/native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useApp } from '../context/AppContext';
import { colors, radius, spacing } from '../lib/theme';
import { formatINR } from '../lib/utils';
import { EmptyState, GradientButton, Input, OutlineButton, Card, KA } from '../components/ui';
import { Customer, KhataEntry } from '../lib/types';

export default function CustomersScreen() {
  const nav = useNavigation<any>();
  const { repo, showToast, refreshStats, settings, setScanContext } = useApp();
  const [list, setList] = useState<Customer[]>([]);
  const [search, setSearch] = useState('');
  const [modal, setModal] = useState(false);
  const [detail, setDetail] = useState<Customer | null>(null);
  const [history, setHistory] = useState<KhataEntry[]>([]);
  const [form, setForm] = useState({ name: '', phone: '', address: '', gstin: '', notes: '' });
  const [payAmt, setPayAmt] = useState('');
  const [udhaarAmt, setUdhaarAmt] = useState('');

  const load = useCallback(async () => {
    setList(await repo.getCustomers(search));
  }, [repo, search]);

  useFocusEffect(useCallback(() => { load(); }, [load]));

  const openDetail = async (c: Customer) => {
    setDetail(c);
    setHistory(await repo.getKhataHistory(c.id));
  };

  const save = async () => {
    if (!form.name.trim()) return showToast('Name required', 'error');
    await repo.upsertCustomer(form as any);
    setModal(false);
    setForm({ name: '', phone: '', address: '', gstin: '', notes: '' });
    showToast('Customer saved', 'success');
    load();
  };

  const recordPayment = async () => {
    if (!detail) return;
    const amt = Number(payAmt);
    if (!amt) return showToast('Enter amount', 'error');
    await repo.addKhataEntry({ customerId: detail.id, type: 'Payment', amount: amt, method: 'Cash', note: 'Payment received' });
    setPayAmt('');
    await refreshStats();
    const c = await repo.getCustomer(detail.id);
    if (c) openDetail(c);
    load();
    showToast('Payment recorded', 'success');
  };

  const recordUdhaar = async () => {
    if (!detail) return;
    const amt = Number(udhaarAmt);
    if (!amt) return showToast('Enter amount', 'error');
    await repo.addKhataEntry({ customerId: detail.id, type: 'Udhaar', amount: amt, note: 'Manual udhaar' });
    setUdhaarAmt('');
    await refreshStats();
    const c = await repo.getCustomer(detail.id);
    if (c) openDetail(c);
    load();
    showToast('Udhaar added', 'success');
  };

  const whatsappReminder = async () => {
    if (!detail) return;
    const phone = (detail.phone || '').replace(/\D/g, '');
    const msg = encodeURIComponent(
      `Namaste ${detail.name},\nAapka pending balance ${formatINR(detail.balance, 2)} hai at ${settings?.shop_name || 'Hashmi'}.\nKripya payment kar dein.${settings?.upi_id ? `\nUPI: ${settings.upi_id}` : ''}`
    );
    const url = phone ? `https://wa.me/91${phone}?text=${msg}` : `https://wa.me/?text=${msg}`;
    try {
      await Linking.openURL(url);
    } catch {
      await Share.share({ message: decodeURIComponent(msg) });
    }
  };

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <View style={styles.header}>
        <Pressable onPress={() => nav.goBack()}><Ionicons name="arrow-back" size={24} color={colors.text} /></Pressable>
        <Text style={styles.title}>Customers / Khata</Text>
        <Pressable onPress={() => setModal(true)}><Ionicons name="add" size={26} color={colors.amber} /></Pressable>
      </View>

      <View style={{ paddingHorizontal: 16 }}>
        <Input value={search} onChangeText={setSearch} placeholder="Search name / phone" onSubmitEditing={load} />
      </View>

      <FlatList
        data={list}
        keyExtractor={(c) => String(c.id)}
        contentContainerStyle={{ padding: 16, paddingBottom: 40 }}
        ListEmptyComponent={<EmptyState icon="people-outline" title="No customers" subtitle="Add customers to track udhaar / khata." actionLabel="Add customer" onAction={() => setModal(true)} />}
        renderItem={({ item }) => (
          <Pressable onPress={() => openDetail(item)} style={styles.row}>
            <View style={{ flex: 1 }}>
              <Text style={styles.name}>{item.name}</Text>
              <Text style={styles.meta}>{item.phone || 'No phone'}</Text>
            </View>
            <Text style={[styles.bal, { color: item.balance > 0 ? colors.warning : colors.green }]}>
              {formatINR(item.balance)}
            </Text>
          </Pressable>
        )}
      />

      <Modal visible={!!detail} animationType="slide" onRequestClose={() => setDetail(null)}>
        <SafeAreaView style={{ flex: 1, backgroundColor: colors.bg }}>
          <View style={styles.header}>
            <Pressable onPress={() => setDetail(null)}><Ionicons name="close" size={24} color={colors.text} /></Pressable>
            <Text style={styles.title}>{detail?.name}</Text>
            <Pressable onPress={() => { setScanContext({ mode: 'khata', title: 'Scan invoice QR' }); nav.navigate('ScanModal'); }}>
              <Ionicons name="qr-code-outline" size={22} color={colors.amber} />
            </Pressable>
          </View>
          {detail ? (
            <KA>
              <ScrollForm>
                <Card>
                  <Text style={{ color: colors.textMuted }}>Pending balance</Text>
                  <Text style={{ color: colors.warning, fontSize: 32, fontWeight: '900' }}>{formatINR(detail.balance)}</Text>
                  <Text style={{ color: colors.textSecondary }}>{detail.phone} · {detail.address}</Text>
                </Card>
                <Input label="Record payment ₹" value={payAmt} onChangeText={setPayAmt} keyboardType="decimal-pad" />
                <GradientButton title="Record payment" onPress={recordPayment} icon="cash" />
                <Input label="Add udhaar ₹" value={udhaarAmt} onChangeText={setUdhaarAmt} keyboardType="decimal-pad" />
                <OutlineButton title="Add udhaar" onPress={recordUdhaar} color={colors.warning} />
                <OutlineButton title="WhatsApp reminder" icon="logo-whatsapp" color={colors.green} onPress={whatsappReminder} style={{ marginTop: 10 }} />
                <Text style={[styles.title, { marginTop: 20, marginBottom: 10 }]}>History</Text>
                {history.map((h) => (
                  <Card key={h.id} style={{ marginBottom: 8 }}>
                    <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                      <Text style={{ color: h.type === 'Payment' || h.type === 'Credit' ? colors.green : colors.warning, fontWeight: '800' }}>
                        {h.type} {formatINR(h.amount)}
                      </Text>
                      <Text style={{ color: colors.textMuted, fontSize: 11 }}>{new Date(h.created_at).toLocaleDateString('en-IN')}</Text>
                    </View>
                    <Text style={{ color: colors.textSecondary, marginTop: 4 }}>{h.note || h.method}</Text>
                  </Card>
                ))}
              </ScrollForm>
            </KA>
          ) : null}
        </SafeAreaView>
      </Modal>

      <Modal visible={modal} animationType="slide" onRequestClose={() => setModal(false)}>
        <SafeAreaView style={{ flex: 1, backgroundColor: colors.bg }}>
          <View style={styles.header}>
            <Pressable onPress={() => setModal(false)}><Ionicons name="close" size={24} color={colors.text} /></Pressable>
            <Text style={styles.title}>Add customer</Text>
            <View style={{ width: 24 }} />
          </View>
          <KA>
            <ScrollForm>
              <Input label="Name" value={form.name} onChangeText={(t) => setForm({ ...form, name: t })} />
              <Input label="Phone" value={form.phone} onChangeText={(t) => setForm({ ...form, phone: t })} keyboardType="phone-pad" />
              <Input label="Address" value={form.address} onChangeText={(t) => setForm({ ...form, address: t })} />
              <Input label="GSTIN" value={form.gstin} onChangeText={(t) => setForm({ ...form, gstin: t })} />
              <Input label="Notes" value={form.notes} onChangeText={(t) => setForm({ ...form, notes: t })} />
              <GradientButton title="Save" onPress={save} />
            </ScrollForm>
          </KA>
        </SafeAreaView>
      </Modal>
    </SafeAreaView>
  );
}

function ScrollForm({ children }: { children: React.ReactNode }) {
  const { ScrollView } = require('react-native');
  return <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 40 }} keyboardShouldPersistTaps="handled">{children}</ScrollView>;
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.bg },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: spacing.lg, paddingTop: 14, paddingBottom: 10 },
  title: { color: colors.text, fontSize: 18, fontWeight: '800' },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.card,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.cardBorder,
    padding: 14,
    marginBottom: 10,
  },
  name: { color: colors.text, fontWeight: '800' },
  meta: { color: colors.textMuted, marginTop: 2, fontSize: 12 },
  bal: { fontWeight: '900', fontSize: 16 },
});
