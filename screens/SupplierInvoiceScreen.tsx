import React, { useState } from 'react';
import { View, Text, StyleSheet, ScrollView, Pressable, Image } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import * as ImagePicker from 'expo-image-picker';
import { useFocusEffect, useNavigation, useRoute } from '@react-navigation/native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useApp } from '../context/AppContext';
import { colors, radius, spacing } from '../lib/theme';
import { safeNum } from '../lib/utils';
import { Card, GradientButton, Input, OutlineButton, KA, Chip } from '../components/ui';
import { Supplier } from '../lib/types';

interface Line {
  name: string;
  sku: string;
  oem: string;
  qty: string;
  purchase_price: string;
  brand: string;
}

/** Honest OCR: we never invent line items. Photo is stored for reference; user enters/edits lines manually. */
export default function SupplierInvoiceScreen() {
  const nav = useNavigation<any>();
  const route = useRoute<any>();
  const { repo, showToast, refreshStats, setScanContext } = useApp();
  const [photo, setPhoto] = useState('');
  const [lines, setLines] = useState<Line[]>([{ name: '', sku: '', oem: '', qty: '1', purchase_price: '0', brand: '' }]);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [supplierId, setSupplierId] = useState<number | null>(null);
  const [ocrNote, setOcrNote] = useState('Photo attached for reference. Enter lines manually — OCR never invents parts.');

  React.useEffect(() => {
    repo.getSuppliers().then(setSuppliers);
  }, [repo]);

  useFocusEffect(React.useCallback(() => {
    const sid = route.params?.scannedItemId;
    const meta = route.params?.scannedMeta;
    if (!route.params?.bump) return;
    if (sid) {
      repo.getItem(sid).then((it) => {
        if (it) setLines((xs) => [...xs.filter((l) => l.name.trim()), { name: it.name, sku: it.sku, oem: it.oem, qty: '1', purchase_price: String(it.purchase_price || 0), brand: it.brand }]);
      });
    } else if (meta || route.params?.scannedCode) {
      setLines((xs) => [...xs.filter((l) => l.name.trim()), { name: meta?.name || '', sku: meta?.sku || route.params.scannedCode || '', oem: meta?.oem || '', qty: '1', purchase_price: '0', brand: meta?.brand || '' }]);
    }
  }, [route.params?.bump]));

  const pick = async (cam: boolean) => {
    const perm = cam
      ? await ImagePicker.requestCameraPermissionsAsync()
      : await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!perm.granted) return showToast('Permission needed', 'error');
    const res = cam
      ? await ImagePicker.launchCameraAsync({ quality: 0.7 })
      : await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: 0.7 });
    if (!res.canceled && res.assets?.[0]) {
      setPhoto(res.assets[0].uri);
      setOcrNote('Invoice photo saved. Review and type each line below. No invented OCR data.');
    }
  };

  const addAll = async () => {
    const parsed = lines
      .filter((l) => l.name.trim() && safeNum(l.qty) > 0)
      .map((l) => ({
        name: l.name.trim(),
        sku: l.sku.trim() || undefined,
        oem: l.oem.trim() || undefined,
        brand: l.brand.trim() || undefined,
        qty: safeNum(l.qty),
        purchase_price: safeNum(l.purchase_price),
      }));
    if (!parsed.length) return showToast('Add at least one valid line', 'error');
    const res = await repo.importSupplierInvoiceLines(parsed, supplierId);
    await refreshStats();
    showToast(`Created ${res.created}, updated ${res.updated}`, 'success');
    nav.goBack();
  };

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <View style={styles.header}>
        <Pressable onPress={() => nav.goBack()}><Ionicons name="arrow-back" size={24} color={colors.text} /></Pressable>
        <Text style={styles.title}>Supplier invoice</Text>
        <Pressable onPress={() => { setScanContext({ mode: 'supplier_invoice', title: 'Scan part for invoice', returnTo: 'SupplierInvoice' }); nav.navigate('ScanModal'); }}>
          <Ionicons name="qr-code-outline" size={22} color={colors.amber} />
        </Pressable>
      </View>
      <KA>
        <ScrollView contentContainerStyle={{ padding: spacing.lg, paddingBottom: 40 }}>
          <Card>
            <Text style={{ color: colors.text, fontWeight: '800' }}>Photo / upload invoice</Text>
            <Text style={{ color: colors.textMuted, marginTop: 6, lineHeight: 18 }}>{ocrNote}</Text>
            {photo ? <Image source={{ uri: photo }} style={styles.photo} /> : null}
            <View style={{ flexDirection: 'row', gap: 8, marginTop: 12 }}>
              <OutlineButton title="Camera" icon="camera" onPress={() => pick(true)} style={{ flex: 1 }} />
              <OutlineButton title="Gallery" icon="images" onPress={() => pick(false)} style={{ flex: 1 }} />
            </View>
          </Card>

          <Text style={styles.lbl}>Supplier</Text>
          <ScrollView horizontal style={{ marginBottom: 12 }}>
            <Chip label="None" active={!supplierId} onPress={() => setSupplierId(null)} />
            {suppliers.map((s) => (
              <Chip key={s.id} label={s.name} active={supplierId === s.id} onPress={() => setSupplierId(s.id)} />
            ))}
          </ScrollView>

          <Text style={styles.lbl}>Lines (review / edit)</Text>
          {lines.map((l, idx) => (
            <Card key={idx} style={{ marginBottom: 10 }}>
              <Input label="Part name" value={l.name} onChangeText={(t) => setLines((xs) => xs.map((x, i) => i === idx ? { ...x, name: t } : x))} containerStyle={{ marginBottom: 8 }} />
              <View style={{ flexDirection: 'row', gap: 8 }}>
                <View style={{ flex: 1 }}><Input label="SKU" value={l.sku} onChangeText={(t) => setLines((xs) => xs.map((x, i) => i === idx ? { ...x, sku: t } : x))} containerStyle={{ marginBottom: 8 }} /></View>
                <View style={{ flex: 1 }}><Input label="OEM" value={l.oem} onChangeText={(t) => setLines((xs) => xs.map((x, i) => i === idx ? { ...x, oem: t } : x))} containerStyle={{ marginBottom: 8 }} /></View>
              </View>
              <View style={{ flexDirection: 'row', gap: 8 }}>
                <View style={{ flex: 1 }}><Input label="Qty" value={l.qty} onChangeText={(t) => setLines((xs) => xs.map((x, i) => i === idx ? { ...x, qty: t } : x))} keyboardType="decimal-pad" containerStyle={{ marginBottom: 0 }} /></View>
                <View style={{ flex: 1 }}><Input label="Purchase ₹" value={l.purchase_price} onChangeText={(t) => setLines((xs) => xs.map((x, i) => i === idx ? { ...x, purchase_price: t } : x))} keyboardType="decimal-pad" containerStyle={{ marginBottom: 0 }} /></View>
              </View>
            </Card>
          ))}

          <OutlineButton title="Add line" icon="add" onPress={() => setLines((xs) => [...xs, { name: '', sku: '', oem: '', qty: '1', purchase_price: '0', brand: '' }])} />
          <GradientButton title="Add All to inventory (stock IN)" onPress={addAll} style={{ marginTop: 12 }} icon="download" />
        </ScrollView>
      </KA>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.bg },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: spacing.lg, paddingTop: 14, paddingBottom: 10 },
  title: { color: colors.text, fontSize: 18, fontWeight: '800' },
  photo: { width: '100%', height: 160, borderRadius: radius.md, marginTop: 12 },
  lbl: { color: colors.textMuted, fontSize: 11, fontWeight: '700', letterSpacing: 1, marginTop: 16, marginBottom: 8, textTransform: 'uppercase' },
});
