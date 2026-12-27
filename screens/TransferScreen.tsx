import React, { useEffect, useState } from 'react';
import { View, Text, StyleSheet, ScrollView, Pressable, FlatList } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useNavigation, useRoute } from '@react-navigation/native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useApp } from '../context/AppContext';
import { colors, spacing } from '../lib/theme';
import { Card, Chip, EmptyState, GradientButton, Input, OutlineButton } from '../components/ui';
import { Item, LocationSite } from '../lib/types';

export default function TransferScreen() {
  const nav = useNavigation<any>();
  const route = useRoute<any>();
  const { repo, showToast, setScanContext, refreshStats } = useApp();
  const [locations, setLocations] = useState<LocationSite[]>([]);
  const [items, setItems] = useState<Item[]>([]);
  const [itemId, setItemId] = useState<number | null>(route.params?.itemId ?? null);
  const [itemName, setItemName] = useState('');
  const [fromId, setFromId] = useState<number | null>(null);
  const [toId, setToId] = useState<number | null>(null);
  const [qty, setQty] = useState('1');
  const [note, setNote] = useState('');
  const [history, setHistory] = useState<any[]>([]);
  const [picker, setPicker] = useState(false);

  useEffect(() => {
    (async () => {
      const locs = await repo.getLocations();
      setLocations(locs);
      if (locs[0]) setFromId(locs[0].id);
      if (locs[1]) setToId(locs[1].id);
      setHistory(await repo.getTransfers());
      if (route.params?.itemId) {
        const it = await repo.getItem(route.params.itemId);
        if (it) { setItemId(it.id); setItemName(it.name); }
      }
    })();
  }, []);

  useEffect(() => {
    const sid = route.params?.scannedItemId;
    if (sid) {
      repo.getItem(sid).then((it) => {
        if (it) { setItemId(it.id); setItemName(it.name); }
      });
    }
  }, [route.params?.bump]);

  const submit = async () => {
    if (!itemId || !fromId || !toId) return showToast('Select item and locations', 'error');
    const res = await repo.transferStock({ itemId, fromSiteId: fromId, toSiteId: toId, qty: Number(qty) || 0, note });
    if (!res.ok) showToast(res.error, 'error');
    else {
      showToast('Transferred', 'success');
      setHistory(await repo.getTransfers());
      await refreshStats();
    }
  };

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <View style={styles.header}>
        <Pressable onPress={() => nav.goBack()}><Ionicons name="arrow-back" size={24} color={colors.text} /></Pressable>
        <Text style={styles.title}>Transfer stock</Text>
        <Pressable onPress={() => { setScanContext({ mode: 'transfer', title: 'Scan item to transfer', returnTo: 'Transfer' }); nav.navigate('ScanModal'); }}>
          <Ionicons name="qr-code-outline" size={22} color={colors.amber} />
        </Pressable>
      </View>
      <ScrollView contentContainerStyle={{ padding: spacing.lg }}>
        <OutlineButton title={itemName || 'Pick / scan item'} onPress={async () => { setItems(await repo.getItems()); setPicker(true); }} />
        <Text style={styles.lbl}>From</Text>
        <ScrollView horizontal>{locations.map((l) => <Chip key={l.id} label={l.name} active={fromId === l.id} onPress={() => setFromId(l.id)} />)}</ScrollView>
        <Text style={styles.lbl}>To</Text>
        <ScrollView horizontal>{locations.map((l) => <Chip key={`t${l.id}`} label={l.name} active={toId === l.id} onPress={() => setToId(l.id)} />)}</ScrollView>
        <Input label="Qty" value={qty} onChangeText={setQty} keyboardType="decimal-pad" />
        <Input label="Note" value={note} onChangeText={setNote} />
        <GradientButton title="Transfer" onPress={submit} icon="swap-horizontal" />

        <Text style={[styles.title, { marginTop: 24, marginBottom: 10 }]}>History</Text>
        {history.length === 0 ? <EmptyState icon="swap-horizontal-outline" title="No transfers" /> : history.map((t) => (
          <Card key={t.id} style={{ marginBottom: 8 }}>
            <Text style={{ color: colors.text, fontWeight: '700' }}>{t.item_name}</Text>
            <Text style={{ color: colors.textSecondary }}>{t.from_name} → {t.to_name} · qty {t.qty}</Text>
            <Text style={{ color: colors.textMuted, fontSize: 11 }}>{new Date(t.created_at).toLocaleString('en-IN')}</Text>
          </Card>
        ))}
      </ScrollView>

      {picker ? (
        <View style={StyleSheet.absoluteFill}>
          <SafeAreaView style={{ flex: 1, backgroundColor: colors.bg }}>
            <View style={styles.header}>
              <Pressable onPress={() => setPicker(false)}><Ionicons name="close" size={24} color={colors.text} /></Pressable>
              <Text style={styles.title}>Pick item</Text>
              <View style={{ width: 24 }} />
            </View>
            <FlatList data={items} keyExtractor={(i) => String(i.id)} contentContainerStyle={{ padding: 16 }}
              renderItem={({ item }) => (
                <Pressable onPress={() => { setItemId(item.id); setItemName(item.name); setPicker(false); }} style={{ padding: 14, backgroundColor: colors.card, borderRadius: 12, marginBottom: 8 }}>
                  <Text style={{ color: colors.text, fontWeight: '700' }}>{item.name}</Text>
                  <Text style={{ color: colors.textMuted }}>Stock {item.qty}</Text>
                </Pressable>
              )} />
          </SafeAreaView>
        </View>
      ) : null}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.bg },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: spacing.lg, paddingTop: 14, paddingBottom: 10 },
  title: { color: colors.text, fontSize: 18, fontWeight: '800' },
  lbl: { color: colors.textMuted, marginTop: 12, marginBottom: 8, fontWeight: '700', fontSize: 11, letterSpacing: 1, textTransform: 'uppercase' },
});
