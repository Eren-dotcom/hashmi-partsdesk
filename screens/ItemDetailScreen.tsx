import React, { useCallback, useState } from 'react';
import { View, Text, StyleSheet, ScrollView, Pressable, Image, Share, Platform } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect, useNavigation, useRoute } from '@react-navigation/native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { useApp } from '../context/AppContext';
import { colors, gradients, radius, spacing } from '../lib/theme';
import { fitmentToString, formatINR, formatQty, locationLabel, parseFitment } from '../lib/utils';
import { buildLabelSheetHtml, makeQrDataUrl, shareHtmlPdf } from '../lib/pdf';
import {
  Badge,
  Card,
  ConfirmModal,
  GradientButton,
  OutlineButton,
  Stepper,
} from '../components/ui';
import { Item, StockMovement } from '../lib/types';

export default function ItemDetailScreen() {
  const nav = useNavigation<any>();
  const route = useRoute<any>();
  const insets = useSafeAreaInsets();
  const id = route.params?.id as number;
  const { repo, showToast, refreshStats, isOwner, setScanContext, tr } = useApp();
  const [item, setItem] = useState<Item | null>(null);
  const [movements, setMovements] = useState<StockMovement[]>([]);
  const [qty, setQty] = useState(1);
  const [confirmDel, setConfirmDel] = useState(false);
  const [catName, setCatName] = useState('');

  const load = useCallback(async () => {
    const it = await repo.getItem(id);
    setItem(it);
    if (it) {
      const mov = await repo.getMovements(id, 40);
      setMovements(mov);
      if (it.category_id) {
        const cats = await repo.getCategories();
        setCatName(cats.find((c) => c.id === it.category_id)?.name || '');
      }
    }
  }, [id, repo]);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load])
  );

  if (!item) {
    return (
      <SafeAreaView style={styles.safe}>
        <Text style={{ color: colors.text, padding: 20 }}>Loading…</Text>
      </SafeAreaView>
    );
  }

  const status = item.qty <= 0 ? 'out' : item.qty <= item.reorder_point ? 'low' : 'ok';
  const fitment = fitmentToString(parseFitment(item.fitment_json));

  const stock = async (dir: 'IN' | 'OUT') => {
    const res = await repo.adjustStock({
      itemId: item.id,
      direction: dir,
      qty,
      reason: dir === 'IN' ? 'Manual Stock In' : 'Manual Stock Out',
    });
    if (!res.ok) showToast(res.error, 'error');
    else {
      showToast(`${dir} ${qty} OK`, 'success');
      await refreshStats();
      await load();
    }
  };

  const shareLabel = async () => {
    const payload = JSON.stringify({
      sku: item.sku,
      oem: item.oem,
      name: item.name,
      barcode: item.barcode || item.sku,
    });
    const qr = await makeQrDataUrl(payload);
    const html = buildLabelSheetHtml([
      {
        name: item.name,
        sku: item.sku,
        selling_price: item.selling_price,
        rack: item.rack,
        shelf: item.shelf,
        bin: item.bin,
        qrDataUrl: qr,
      },
    ]);
    await shareHtmlPdf(html, `Label-${item.sku}`);
  };

  const onDelete = async () => {
    await repo.deleteItem(item.id);
    await refreshStats();
    showToast('Item deleted', 'success');
    nav.goBack();
  };

  return (
    <SafeAreaView style={styles.safe} edges={['bottom']}>
      <View style={[styles.header, { paddingTop: Math.max(insets.top, 12) + 4 }]}>
        <Pressable onPress={() => nav.goBack()} hitSlop={10}>
          <Ionicons name="arrow-back" size={24} color={colors.text} />
        </Pressable>
        <Text style={styles.title}>Item Detail</Text>
        <Pressable onPress={() => { setScanContext({ mode: 'find', title: 'Scan another item' }); nav.navigate('ScanModal'); }} hitSlop={10}>
          <Ionicons name="qr-code-outline" size={22} color={colors.amber} />
        </Pressable>
        <Pressable onPress={() => nav.navigate('AddItem', { id: item.id })}>
          <Ionicons name="create-outline" size={22} color={colors.amber} />
        </Pressable>
      </View>

      <ScrollView contentContainerStyle={{ padding: spacing.lg, paddingBottom: 40 }}>
        <View style={styles.photoWrap}>
          {item.photo_uri ? (
            <Image source={{ uri: item.photo_uri }} style={styles.photo} />
          ) : (
            <View style={styles.photoPlaceholder}>
              <Ionicons name="image-outline" size={40} color={colors.textMuted} />
            </View>
          )}
          <View style={{ position: 'absolute', top: 12, right: 12 }}>
            {status === 'ok' ? (
              <Badge text={tr('inStockLabel')} color={colors.green} />
            ) : status === 'low' ? (
              <Badge text={tr('lowStock')} color={colors.warning} />
            ) : (
              <Badge text={tr('outOfStock')} color={colors.red} />
            )}
          </View>
        </View>

        <Text style={styles.name}>{item.name}</Text>
        <Text style={styles.meta}>
          {item.brand || '—'} · {catName || 'Uncategorized'} · {fitment || 'Universal fitment'}
        </Text>

        <View style={styles.kpiRow}>
          <Card style={styles.kpi}>
            <Text style={styles.kpiLabel}>SKU</Text>
            <Text style={styles.kpiVal}>{item.sku || '—'}</Text>
          </Card>
          <Card style={styles.kpi}>
            <Text style={styles.kpiLabel}>OEM</Text>
            <Text style={styles.kpiVal}>{item.oem || '—'}</Text>
          </Card>
        </View>

        <View style={styles.kpiRow}>
          <Card style={styles.kpi}>
            <Text style={styles.kpiLabel}>{tr('quantity')}</Text>
            <Text style={[styles.kpiVal, { fontSize: 28 }]}>{formatQty(item.qty)}</Text>
          </Card>
          <Card style={styles.kpi}>
            <Text style={styles.kpiLabel}>{tr('sellingPrice')}</Text>
            <Text style={[styles.kpiVal, { color: colors.amber, fontSize: 22 }]}>{formatINR(item.selling_price)}</Text>
          </Card>
        </View>

        <Card style={{ marginTop: 10 }}>
          <Text style={styles.section}>Item Location</Text>
          <Text style={{ color: colors.amber, fontWeight: '800', fontSize: 18 }}>
            {locationLabel(item.rack, item.shelf, item.bin)}
          </Text>
          <Text style={{ color: colors.textMuted, marginTop: 4 }}>
            {item.warehouse || 'Shop'} · Rack {item.rack || '—'} · Shelf {item.shelf || '—'} · Bin {item.bin || '—'}
          </Text>
        </Card>

        <Card style={{ marginTop: 10 }}>
          <Row label="Barcode" value={item.barcode || '—'} />
          <Row label="HSN" value={item.hsn || '—'} />
          <Row label="GST" value={`${item.gst_percent}%`} />
          <Row label="MRP" value={formatINR(item.mrp)} />
          {isOwner ? <Row label="Purchase" value={formatINR(item.purchase_price)} /> : null}
          <Row label="Reorder at" value={String(item.reorder_point)} />
          <Row label="Warranty" value={`${item.warranty_months} mo`} />
          <Row label="Unit" value={item.unit} />
          {item.notes ? <Row label="Notes" value={item.notes} /> : null}
        </Card>

        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 16, marginBottom: 8 }}>
          <Text style={{ color: colors.textSecondary, fontWeight: '700' }}>Adjust qty</Text>
          <Stepper value={qty} onChange={setQty} />
        </View>

        <View style={styles.btnRow}>
          <GradientButton title={tr('stockIn')} onPress={() => stock('IN')} colors={gradients.green} style={{ flex: 1 }} icon="arrow-down" />
          <View style={{ width: 10 }} />
          <GradientButton title={tr('stockOut')} onPress={() => stock('OUT')} colors={gradients.red} style={{ flex: 1 }} icon="arrow-up" />
        </View>

        <View style={styles.btnRow}>
          <OutlineButton title="Edit" icon="create-outline" onPress={() => nav.navigate('AddItem', { id: item.id })} style={{ flex: 1 }} />
          <View style={{ width: 10 }} />
          <OutlineButton title="QR Label" icon="qr-code-outline" onPress={shareLabel} style={{ flex: 1 }} />
        </View>

        <View style={styles.btnRow}>
          <OutlineButton
            title="Transfer"
            icon="swap-horizontal"
            onPress={() => nav.navigate('Transfer', { itemId: item.id })}
            style={{ flex: 1 }}
          />
          <View style={{ width: 10 }} />
          <OutlineButton title="Delete" icon="trash-outline" color={colors.red} onPress={() => setConfirmDel(true)} style={{ flex: 1 }} />
        </View>

        <Text style={[styles.section, { marginTop: 20 }]}>Movement history</Text>
        {movements.length === 0 ? (
          <Card><Text style={{ color: colors.textMuted, textAlign: 'center' }}>No movements yet</Text></Card>
        ) : (
          movements.map((m) => (
            <Card key={m.id} style={styles.mov}>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                <Text style={{ color: m.direction === 'IN' ? colors.green : colors.red, fontWeight: '900' }}>
                  {m.direction} {formatQty(m.qty)}
                </Text>
                <Text style={{ color: colors.textMuted, fontSize: 11 }}>
                  {new Date(m.created_at).toLocaleString('en-IN')}
                </Text>
              </View>
              <Text style={{ color: colors.textSecondary, marginTop: 4 }}>
                Bal {formatQty(m.balance_after)} · {m.reason}{m.invoice_ref ? ` · ${m.invoice_ref}` : ''}
              </Text>
            </Card>
          ))
        )}
      </ScrollView>

      <ConfirmModal
        visible={confirmDel}
        title="Delete item?"
        message="This removes the part and its stock ledger permanently."
        danger
        confirmText="Delete"
        onCancel={() => setConfirmDel(false)}
        onConfirm={onDelete}
      />
    </SafeAreaView>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <View style={{ flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 6 }}>
      <Text style={{ color: colors.textMuted }}>{label}</Text>
      <Text style={{ color: colors.text, fontWeight: '600', maxWidth: '60%', textAlign: 'right' }}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.bg },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.lg,
    paddingTop: 14, paddingBottom: 10,
  },
  title: { color: colors.text, fontSize: 18, fontWeight: '800' },
  photoWrap: { borderRadius: radius.xl, overflow: 'hidden', backgroundColor: colors.card, marginBottom: 14 },
  photo: { width: '100%', height: 220 },
  photoPlaceholder: { height: 180, alignItems: 'center', justifyContent: 'center' },
  name: { color: colors.text, fontSize: 22, fontWeight: '900' },
  meta: { color: colors.textSecondary, marginTop: 4, marginBottom: 12 },
  kpiRow: { flexDirection: 'row', gap: 10 },
  kpi: { flex: 1, marginTop: 0 },
  kpiLabel: { color: colors.textMuted, fontSize: 11, fontWeight: '700' },
  kpiVal: { color: colors.text, fontWeight: '800', marginTop: 4 },
  section: { color: colors.text, fontWeight: '800', fontSize: 15, marginBottom: 8 },
  btnRow: { flexDirection: 'row', marginTop: 10 },
  mov: { marginBottom: 8, paddingVertical: 12 },
});
