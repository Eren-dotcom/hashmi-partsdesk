import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  Pressable,
  FlatList,
  Modal,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect, useNavigation, useRoute } from '@react-navigation/native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { useApp } from '../context/AppContext';
import { colors, radius, spacing } from '../lib/theme';
import { amountInWords, formatINR, safeNum } from '../lib/utils';
import {
  Card,
  Chip,
  GradientButton,
  Input,
  KA,
  OutlineButton,
  Stepper,
} from '../components/ui';
import { Customer, Item } from '../lib/types';

interface Line {
  key: string;
  item_id?: number | null;
  name: string;
  sku: string;
  hsn: string;
  qty: number;
  rate: number;
  discount: number;
  gst_percent: number;
}

export default function NewInvoiceScreen() {
  const nav = useNavigation<any>();
  const route = useRoute<any>();
  const insets = useSafeAreaInsets();
  const { repo, showToast, setScanContext, refreshStats, settings, tr } = useApp();

  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [customerGstin, setCustomerGstin] = useState('');
  const [customerId, setCustomerId] = useState<number | null>(null);
  const [customerBalance, setCustomerBalance] = useState(0);
  const [lines, setLines] = useState<Line[]>([]);
  const [discount, setDiscount] = useState('0');
  const [paid, setPaid] = useState('');
  const [method, setMethod] = useState('Cash');
  const [interstate, setInterstate] = useState(false);
  const [notes, setNotes] = useState('');
  const [picker, setPicker] = useState(false);
  const [search, setSearch] = useState('');
  const [custSearch, setCustSearch] = useState('');
  const [items, setItems] = useState<Item[]>([]);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [showCust, setShowCust] = useState(false);
  const [saving, setSaving] = useState(false);

  const invoiceNoPreview = useMemo(() => {
    if (!settings) return 'HSH-0001';
    return `${settings.invoice_prefix}${String(settings.next_invoice_no).padStart(4, '0')}`;
  }, [settings]);

  const loadCustomers = useCallback(async (q?: string) => {
    const list = await repo.getCustomers(q);
    setCustomers(list);
  }, [repo]);

  useFocusEffect(
    useCallback(() => {
      loadCustomers();
    }, [loadCustomers])
  );

  const openCustomerPicker = async () => {
    setCustSearch('');
    await loadCustomers();
    setShowCust(true);
  };

  const selectCustomer = (c: Customer) => {
    setCustomerId(c.id);
    setCustomerName(c.name);
    setCustomerPhone(c.phone || '');
    setCustomerGstin(c.gstin || '');
    setCustomerBalance(c.balance || 0);
    setShowCust(false);
  };

  // Handle scanned item
  useEffect(() => {
    const sid = route.params?.scannedItemId;
    const code = route.params?.scannedCode;
    const bump = route.params?.bump;
    if (!bump) return;
    (async () => {
      const bulkItems = route.params?.scannedItems as Array<{ itemId: number; qty: number }> | undefined;
      if (bulkItems?.length) {
        for (const b of bulkItems) {
          const it = await repo.getItem(b.itemId);
          if (it) for (let i = 0; i < b.qty; i++) addItem(it);
        }
        return;
      }
      if (sid) {
        const it = await repo.getItem(sid);
        if (it) addItem(it);
      } else if (code) {
        showToast(`Unknown code ${code} — pick from inventory or add item first`, 'info');
        setPicker(true);
      }
    })();
  }, [route.params?.bump]);

  const openSearch = async () => {
    setPicker(true);
    setItems(await repo.getItems({ search }));
  };

  const addItem = (it: Item) => {
    setLines((prev) => {
      const idx = prev.findIndex((l) => l.item_id === it.id);
      if (idx >= 0) {
        const copy = [...prev];
        copy[idx] = { ...copy[idx], qty: copy[idx].qty + 1 };
        return copy;
      }
      return [
        ...prev,
        {
          key: `${it.id}-${Date.now()}`,
          item_id: it.id,
          name: it.name,
          sku: it.sku,
          hsn: it.hsn,
          qty: 1,
          rate: it.selling_price,
          discount: 0,
          gst_percent: it.gst_percent,
        },
      ];
    });
    setPicker(false);
  };

  const totals = useMemo(() => {
    let subtotal = 0;
    let gst = 0;
    for (const l of lines) {
      const base = l.qty * l.rate - safeNum(l.discount);
      subtotal += base;
      gst += (base * safeNum(l.gst_percent)) / 100;
    }
    const billDisc = safeNum(discount);
    const taxable = Math.max(0, subtotal - billDisc);
    const ratio = subtotal > 0 ? taxable / subtotal : 1;
    const adjGst = gst * ratio;
    const grand = taxable + adjGst;
    return {
      subtotal,
      discount: billDisc,
      gst: adjGst,
      cgst: interstate ? 0 : adjGst / 2,
      sgst: interstate ? 0 : adjGst / 2,
      igst: interstate ? adjGst : 0,
      grand,
    };
  }, [lines, discount, interstate]);

  const save = async () => {
    if (!lines.length) {
      showToast('Add at least one item', 'error');
      return;
    }
    setSaving(true);
    const paidAmt = paid === '' ? totals.grand : safeNum(paid);
    const res = await repo.createInvoice({
      customer_id: customerId,
      customer_name: customerName || 'Walk-in',
      customer_phone: customerPhone,
      customer_gstin: customerGstin,
      items: lines.map((l) => ({
        item_id: l.item_id,
        name: l.name,
        sku: l.sku,
        hsn: l.hsn,
        qty: l.qty,
        rate: l.rate,
        discount: l.discount,
        gst_percent: l.gst_percent,
      })),
      discount: safeNum(discount),
      is_interstate: interstate,
      paid_amount: paidAmt,
      payment_method: method,
      notes,
    });
    setSaving(false);
    if (!res.ok) {
      showToast(res.error, 'error');
      return;
    }
    await refreshStats();
    showToast(`Saved ${res.invoice_no}`, 'success');
    // Clear stack so Back from detail lands on Invoices list (not scanner / empty maker)
    nav.reset({
      index: 1,
      routes: [
        { name: 'MainTabs', params: { screen: 'Invoices' } },
        { name: 'InvoiceDetail', params: { id: res.id } },
      ],
    });
  };

  const topPad = Math.max(insets.top, 12);

  return (
    <SafeAreaView style={styles.safe} edges={['bottom']}>
      <KA>
        <View style={[styles.header, { paddingTop: topPad }]}>
          <Pressable onPress={() => nav.goBack()} hitSlop={10}><Ionicons name="arrow-back" size={24} color={colors.text} /></Pressable>
          <Text style={styles.title}>{tr('newInvoice')}</Text>
          <Text style={styles.invNo}>{invoiceNoPreview}</Text>
        </View>

        <ScrollView contentContainerStyle={{ padding: spacing.lg, paddingBottom: 40 }} keyboardShouldPersistTaps="handled">
          {/* Cream customer card — type walk-in freely; picker only via people button */}
          <View style={styles.cream}>
            <View style={styles.custRow}>
              <Pressable onPress={openCustomerPicker} hitSlop={8} style={styles.custPickBtn}>
                <Ionicons name="people" size={18} color={colors.creamMuted} />
              </Pressable>
              <View style={{ flex: 1 }}>
                <Input
                  label=""
                  value={customerName}
                  onChangeText={(t) => {
                    setCustomerName(t);
                    // typing walk-in / edit clears linked khata unless exact match later
                    if (customerId) {
                      setCustomerId(null);
                      setCustomerBalance(0);
                    }
                  }}
                  placeholder="Customer name (walk-in OK)"
                  style={styles.creamInput}
                  containerStyle={{ marginBottom: 0 }}
                />
              </View>
              <Text style={{ color: colors.creamMuted }}>·</Text>
              <View style={{ width: 110 }}>
                <Input
                  value={customerPhone}
                  onChangeText={setCustomerPhone}
                  placeholder="Phone"
                  keyboardType="phone-pad"
                  style={styles.creamInput}
                  containerStyle={{ marginBottom: 0 }}
                />
              </View>
            </View>
            <Input
              value={customerGstin}
              onChangeText={setCustomerGstin}
              placeholder="Customer GSTIN (optional)"
              style={styles.creamInput}
              containerStyle={{ marginBottom: 0, marginTop: 8 }}
            />
            {customerId ? (
              <Text style={{ color: colors.creamMuted, marginTop: 8, fontSize: 12, fontWeight: '700' }}>
                Khata linked · balance {formatINR(customerBalance)}
              </Text>
            ) : (
              <Text style={{ color: colors.creamMuted, marginTop: 8, fontSize: 11 }}>
                Type walk-in name, or tap people icon to pick khata customer
              </Text>
            )}
          </View>

          {lines.length === 0 ? (
            <View style={styles.emptyLines}>
              <Ionicons name="cube-outline" size={36} color={colors.textMuted} />
              <Text style={styles.emptyTitle}>{tr('noItemsAdded')}</Text>
              <Text style={styles.emptySub}>{tr('scanOrSearch')}</Text>
            </View>
          ) : (
            lines.map((l, idx) => (
              <Card key={l.key} style={styles.line}>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                  <Text style={{ color: colors.text, fontWeight: '800', flex: 1 }}>{l.name}</Text>
                  <Pressable onPress={() => setLines((xs) => xs.filter((_, i) => i !== idx))}>
                    <Ionicons name="close" size={18} color={colors.red} />
                  </Pressable>
                </View>
                <Text style={{ color: colors.textMuted, fontSize: 11 }}>{l.sku}</Text>
                <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: 8, gap: 10 }}>
                  <Stepper value={l.qty} onChange={(n) => setLines((xs) => xs.map((x, i) => i === idx ? { ...x, qty: n } : x))} />
                  <View style={{ flex: 1 }}>
                    <Input
                      label="Rate"
                      value={String(l.rate)}
                      onChangeText={(t) => setLines((xs) => xs.map((x, i) => i === idx ? { ...x, rate: safeNum(t) } : x))}
                      keyboardType="decimal-pad"
                      containerStyle={{ marginBottom: 0 }}
                    />
                  </View>
                </View>
                <Text style={{ color: colors.amber, fontWeight: '800', marginTop: 6, textAlign: 'right' }}>
                  {formatINR(l.qty * l.rate - l.discount + ((l.qty * l.rate - l.discount) * l.gst_percent) / 100, 2)}
                </Text>
              </Card>
            ))
          )}

          <GradientButton
            title={tr('addItemsByScan')}
            icon="qr-code"
            onPress={() => {
              setScanContext({ mode: 'invoice', title: 'Add items by scan' });
              nav.navigate('ScanModal');
            }}
            style={{ marginTop: 8 }}
          />
          <OutlineButton title="Search inventory" icon="search" onPress={openSearch} style={{ marginTop: 10 }} />
          <OutlineButton
            title="Bulk scan into invoice"
            icon="layers"
            onPress={() => {
              setScanContext({ mode: 'bulk', title: 'Bulk scan → invoice', meta: { bulkFor: 'invoice' } });
              nav.navigate('ScanModal');
            }}
            style={{ marginTop: 10 }}
          />

          <Card style={{ marginTop: 16, backgroundColor: colors.cream }}>
            <Tot label={tr('subtotal')} value={formatINR(totals.subtotal, 2)} dark />
            <View style={{ flexDirection: 'row', alignItems: 'center' }}>
              <Text style={{ color: colors.creamMuted, flex: 1 }}>{tr('discount')}</Text>
              <Input
                value={discount}
                onChangeText={setDiscount}
                keyboardType="decimal-pad"
                style={[styles.creamInput, { width: 100, textAlign: 'right' }]}
                containerStyle={{ marginBottom: 0 }}
              />
            </View>
            {interstate ? (
              <Tot label="IGST" value={formatINR(totals.igst, 2)} dark />
            ) : (
              <>
                <Tot label="CGST" value={formatINR(totals.cgst, 2)} dark />
                <Tot label="SGST" value={formatINR(totals.sgst, 2)} dark />
              </>
            )}
            <View style={styles.grandRow}>
              <Text style={styles.grandLabel}>{tr('grandTotal')}</Text>
              <Text style={styles.grandVal}>{formatINR(totals.grand, 2)}</Text>
            </View>
            <Text style={{ color: colors.creamMuted, fontSize: 11, marginTop: 6, fontStyle: 'italic' }}>
              {amountInWords(totals.grand)}
            </Text>
          </Card>

          <Pressable onPress={() => setInterstate((v) => !v)} style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 12 }}>
            <Ionicons name={interstate ? 'checkbox' : 'square-outline'} size={22} color={colors.amber} />
            <Text style={{ color: colors.textSecondary }}>Interstate (IGST)</Text>
          </Pressable>

          <Text style={styles.label}>Payment</Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', marginBottom: 8 }}>
            {['Cash', 'UPI', 'Bank', 'Udhaar', 'Mixed'].map((m) => (
              <Chip key={m} label={m} active={method === m} onPress={() => {
                setMethod(m);
                if (m === 'Udhaar') setPaid('0');
                if (m === 'Cash' || m === 'UPI' || m === 'Bank') setPaid(String(totals.grand));
              }} />
            ))}
          </View>
          <Input label="Paid amount" value={paid} onChangeText={setPaid} keyboardType="decimal-pad" placeholder={String(totals.grand)} />
          <Input label="Notes" value={notes} onChangeText={setNotes} />

          <GradientButton title={saving ? 'Saving…' : tr('saveInvoice')} onPress={save} disabled={saving} icon="save" />
          <Text style={styles.foot}>{tr('stockDecreases')}</Text>
        </ScrollView>
      </KA>

      {/* Item picker */}
      <Modal visible={picker} animationType="slide" onRequestClose={() => setPicker(false)}>
        <SafeAreaView style={{ flex: 1, backgroundColor: colors.bg }}>
          <View style={styles.header}>
            <Pressable onPress={() => setPicker(false)}><Ionicons name="close" size={24} color={colors.text} /></Pressable>
            <Text style={styles.title}>Add item</Text>
            <View style={{ width: 24 }} />
          </View>
          <View style={{ paddingHorizontal: 16 }}>
            <Input
              value={search}
              onChangeText={async (t) => {
                setSearch(t);
                setItems(await repo.getItems({ search: t }));
              }}
              placeholder="Search inventory"
              autoFocus
            />
          </View>
          <FlatList
            data={items}
            keyExtractor={(i) => String(i.id)}
            contentContainerStyle={{ padding: 16 }}
            ListEmptyComponent={<Text style={{ color: colors.textMuted, textAlign: 'center' }}>No items</Text>}
            renderItem={({ item }) => (
              <Pressable onPress={() => addItem(item)} style={styles.pickRow}>
                <View style={{ flex: 1 }}>
                  <Text style={{ color: colors.text, fontWeight: '700' }}>{item.name}</Text>
                  <Text style={{ color: colors.textMuted, fontSize: 12 }}>{item.sku} · Stock {item.qty}</Text>
                </View>
                <Text style={{ color: colors.amber, fontWeight: '800' }}>{formatINR(item.selling_price)}</Text>
              </Pressable>
            )}
          />
        </SafeAreaView>
      </Modal>

      {/* Customer picker — loads live khata list */}
      <Modal visible={showCust} animationType="slide" onRequestClose={() => setShowCust(false)}>
        <SafeAreaView style={{ flex: 1, backgroundColor: colors.bg }} edges={['top', 'bottom']}>
          <View style={[styles.header, { paddingTop: Math.max(insets.top, 12) }]}>
            <Pressable onPress={() => setShowCust(false)}><Ionicons name="close" size={24} color={colors.text} /></Pressable>
            <Text style={styles.title}>Khata customers</Text>
            <Pressable onPress={() => { setShowCust(false); nav.navigate('Customers'); }}>
              <Ionicons name="add" size={24} color={colors.amber} />
            </Pressable>
          </View>
          <View style={{ paddingHorizontal: 16 }}>
            <Input
              value={custSearch}
              onChangeText={async (t) => {
                setCustSearch(t);
                await loadCustomers(t);
              }}
              placeholder="Search name / phone"
              autoFocus
            />
          </View>
          {custSearch.trim() ? (
            <Pressable
              onPress={() => { setCustomerId(null); setCustomerBalance(0); setCustomerName(custSearch.trim()); setShowCust(false); }}
              style={[styles.pickRow, { marginHorizontal: 16, marginTop: 4 }]}
            >
              <Text style={{ color: colors.amber, fontWeight: '800' }}>Use “{custSearch.trim()}” as walk-in customer</Text>
            </Pressable>
          ) : null}
          <FlatList
            data={customers}
            keyExtractor={(c) => String(c.id)}
            contentContainerStyle={{ padding: 16, paddingBottom: 40 }}
            ListEmptyComponent={
              <Text style={{ color: colors.textMuted, textAlign: 'center', lineHeight: 20 }}>
                No customers yet.{'\n'}Add one in Customers / Khata, or type a walk-in name on the invoice.
              </Text>
            }
            renderItem={({ item: c }) => (
              <Pressable onPress={() => selectCustomer(c)} style={styles.pickRow}>
                <View style={{ flex: 1 }}>
                  <Text style={{ color: colors.text, fontWeight: '700' }}>{c.name}</Text>
                  <Text style={{ color: colors.textMuted }}>{c.phone || 'No phone'}</Text>
                </View>
                <Text style={{ color: c.balance > 0 ? colors.warning : colors.green, fontWeight: '800' }}>
                  {formatINR(c.balance)}
                </Text>
              </Pressable>
            )}
          />
        </SafeAreaView>
      </Modal>
    </SafeAreaView>
  );
}

function Tot({ label, value, dark }: { label: string; value: string; dark?: boolean }) {
  return (
    <View style={{ flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 4 }}>
      <Text style={{ color: dark ? colors.creamMuted : colors.textSecondary }}>{label}</Text>
      <Text style={{ color: dark ? colors.creamText : colors.text, fontWeight: '700' }}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.bg },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: spacing.lg, paddingTop: 14, paddingBottom: 10 },
  title: { color: colors.text, fontSize: 18, fontWeight: '800' },
  invNo: { color: colors.amber, fontWeight: '800', fontSize: 12 },
  cream: {
    backgroundColor: colors.cream,
    borderRadius: radius.lg,
    padding: 14,
    marginBottom: 14,
  },
  custRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  custPickBtn: {
    width: 40,
    height: 40,
    borderRadius: 12,
    backgroundColor: 'rgba(255,255,255,0.7)',
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: '#E5D9C5',
  },
  creamInput: {
    backgroundColor: 'rgba(255,255,255,0.65)',
    borderColor: '#E5D9C5',
    color: colors.creamText,
  },
  emptyLines: { alignItems: 'center', paddingVertical: 36 },
  emptyTitle: { color: colors.text, fontWeight: '800', marginTop: 10 },
  emptySub: { color: colors.textMuted, textAlign: 'center', marginTop: 6, maxWidth: 260 },
  line: { marginBottom: 10 },
  grandRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginTop: 10,
    paddingTop: 10,
    borderTopWidth: 1,
    borderTopColor: '#E5D9C5',
  },
  grandLabel: { color: colors.creamText, fontWeight: '900', fontSize: 16 },
  grandVal: { color: colors.orange, fontWeight: '900', fontSize: 22 },
  label: { color: colors.textMuted, fontSize: 11, fontWeight: '700', letterSpacing: 1, marginTop: 14, marginBottom: 8, textTransform: 'uppercase' },
  foot: { color: colors.textMuted, textAlign: 'center', marginTop: 10, fontSize: 12 },
  pickRow: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 14,
    backgroundColor: colors.card,
    borderRadius: radius.md,
    marginBottom: 8,
    borderWidth: 1,
    borderColor: colors.cardBorder,
  },
});
