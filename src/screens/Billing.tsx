// (5) Fast Billing — scan/search/bulk add, GST split, words, UPI/Cash/Card, CHARGE.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  AvatarTile, Chip, EmptyState, F, ItemPhoto, ModalSheet, NBButton, NBCard, NBInput,
  QtyStepper, ScreenHeader, Segmented, Sticker,
} from '../components';
import { COLORS } from '../constants';
import { useStore } from '../store';
import {
  createCustomer, createInvoice, getItem, getItemByCode, listCustomers, searchItemsSimple,
} from '../db';
import { amountInWordsEn, amountInWordsHi, gstSplit, inr, parseMoney, round2 } from '../format';
import { speakOrNotify, voiceSearchInfo } from '../services';
import type { Customer, Item } from '../types';
import { CUSTOMER_TYPES } from '../constants';

export function BillingScreen() {
  const store = useStore();
  const insets = useSafeAreaInsets();
  const [itemsById, setItemsById] = useState<Map<string, Item>>(new Map());
  const [customer, setCustomer] = useState<Customer | null>(null);
  const [discountStr, setDiscountStr] = useState('');
  const [discountIsPct, setDiscountIsPct] = useState(false);
  const [paidStr, setPaidStr] = useState('');
  const [payMode, setPayMode] = useState('UPI');
  const [intra, setIntra] = useState(true);
  const [customerGstin, setCustomerGstin] = useState('');
  const [charging, setCharging] = useState(false);

  const [custOpen, setCustOpen] = useState(false);
  const [custSearch, setCustSearch] = useState('');
  const [custList, setCustList] = useState<Customer[]>([]);
  const [newCustName, setNewCustName] = useState('');
  const [newCustPhone, setNewCustPhone] = useState('');
  const [newCustType, setNewCustType] = useState('Retail');

  const [itemOpen, setItemOpen] = useState(false);
  const [itemSearch, setItemSearch] = useState('');
  const [itemResults, setItemResults] = useState<Item[]>([]);

  const [quickName, setQuickName] = useState('');
  const [quickPhone, setQuickPhone] = useState('');

  useEffect(() => {
    setIntra(store.settings?.intraState !== false);
  }, [store.settings?.intraState]);

  const loadCartItems = useCallback(async () => {
    const map = new Map<string, Item>();
    for (const l of store.cart) {
      const it = await getItem(l.itemId);
      if (it) map.set(it.id, it);
    }
    setItemsById(map);
  }, [store.cart]);

  useEffect(() => { void loadCartItems(); }, [loadCartItems, store.version]);

  const lines = useMemo(() => {
    const out: Array<{ item: Item; qty: number; rate?: number }> = [];
    for (const l of store.cart) {
      const item = itemsById.get(l.itemId);
      if (item) out.push({ item, qty: l.qty, rate: l.rate });
      else out.push({ item: null as any, qty: l.qty, rate: l.rate });
    }
    return out.filter((l) => l.item);
  }, [store.cart, itemsById]);

  const calc = useMemo(() => {
    const unitOf = (l: { item: Item; rate?: number }) => (l.rate !== undefined ? l.rate : l.item.sellingPrice);
    let subtotal = 0;
    for (const l of lines) subtotal = round2(subtotal + unitOf(l) * l.qty);
    const discInput = parseMoney(discountStr);
    const discount = discountIsPct ? round2((subtotal * discInput) / 100) : Math.min(discInput, subtotal);
    let cgst = 0, sgst = 0, igst = 0;
    for (const l of lines) {
      const gross = unitOf(l) * l.qty;
      const share = subtotal > 0 ? (discount * gross) / subtotal : 0;
      const taxable = round2(gross - share);
      const g = gstSplit(taxable, l.item.gstRate, intra);
      cgst = round2(cgst + g.cgst); sgst = round2(sgst + g.sgst); igst = round2(igst + g.igst);
    }
    const taxableTotal = round2(subtotal - discount);
    const gstTotal = round2(cgst + sgst + igst);
    const total = round2(taxableTotal + gstTotal);
    const paid = paidStr.trim() === '' ? total : Math.min(parseMoney(paidStr), total);
    const due = round2(total - paid);
    return { subtotal, discount: round2(discount), taxableTotal, cgst, sgst, igst, gstTotal, total, paid, due };
  }, [lines, discountStr, discountIsPct, paidStr, intra]);

  const words = store.lang === 'hi' ? amountInWordsHi(calc.total) : amountInWordsEn(calc.total);
  const statusPreview = calc.due <= 0.001 ? 'Paid' : calc.paid > 0 ? 'Partial' : 'Pending';

  const addByScan = useCallback(() => {
    store.openScanner({
      title: 'Add by Scan · Billing',
      mode: 'single',
      defaultDirection: 'IN',
      onCode: async (code, qty) => {
        const item = await getItemByCode(code);
        if (!item) {
          store.closeScanner();
          Alert.alert('New part code', `${code} is not in inventory yet. Fetch its real details, or add it manually — then bill it.`, [
            { text: 'Cancel', style: 'cancel' },
            { text: 'Add manually', onPress: () => store.navigate('AddPart', { prefillCode: code }) },
            { text: 'Fetch details', onPress: () => store.navigate('CodeLookup', { code }) },
          ]);
          return;
        }
        if (qty > item.qty) {
          store.toast(`Only ${item.qty} pcs of ${item.name} in stock`);
          throw new Error(`Only ${item.qty} pcs available`);
        }
        store.addToCart(item.id, qty);
        store.toast(`${item.name} ×${qty} added to bill`);
      },
    });
  }, [store]);

  const searchItems = useCallback(async (q: string) => {
    setItemSearch(q);
    setItemResults(await searchItemsSimple(q, 30));
  }, []);

  const charge = useCallback(async () => {
    if (!lines.length) { store.toast('Cart is empty — add a part first'); return; }
    // Fresh stock re-check (oversell guard at the till).
    for (const l of lines) {
      const fresh = await getItem(l.item.id);
      if (!fresh || l.qty > fresh.qty) {
        store.toast(`Stock changed: only ${fresh?.qty ?? 0} pcs of ${l.item.name} available`);
        void loadCartItems();
        return;
      }
    }
    let customerId = customer?.id || '';
    setCharging(true);
    try {
      if (calc.due > 0.001 && !customerId) {
        if (!quickName.trim() || quickPhone.replace(/\D/g, '').length < 10) {
          Alert.alert('Customer needed for udhaar', 'This bill has a pending amount. Enter the customer name + 10-digit mobile below so the due goes into the khata correctly — or take full payment now.');
          setCharging(false);
          return;
        }
        const created = await createCustomer(
          { name: quickName.trim(), phone: quickPhone.trim(), type: 'Retail' },
          store.user?.name || 'Owner',
        );
        customerId = created.id;
        setCustomer(created);
      }
      const inv = await createInvoice({
        customerId,
        customerName: customer?.name || (customerId ? quickName : 'Walk-in Customer'),
        customerPhone: customer?.phone || (customerId ? quickPhone : ''),
        customerGstin: customerGstin.trim() || undefined,
        lines: lines.map((l) => ({ itemId: l.item.id, qty: l.qty, price: l.rate })),
        discount: calc.discount,
        paidAmount: calc.paid,
        paymentMode: calc.due > 0 && calc.paid === 0 ? 'Credit' : payMode,
        intraState: intra,
        user: store.user?.name || 'Owner',
      });
      store.clearCart();
      setDiscountStr('');
      setPaidStr('');
      setQuickName('');
      setQuickPhone('');
      setCustomerGstin('');
      store.bump();
      store.toast(`Invoice ${inv.invoiceNo} created`);
      store.navigate('InvoiceView', { invoiceId: inv.id, justCreated: true });
    } catch (e:any) {
      Alert.alert('Could not charge', e?.message || 'Try again');
    } finally {
      setCharging(false);
    }
  }, [lines, customer, calc, quickName, quickPhone, payMode, intra, store, loadCartItems]);

  // Double-submit guard: the ref flips synchronously on first tap, closing
  // the window where the async pre-checks run before `charging` state lands.
  const chargeRef = useRef(false);
  const chargeOnce = useCallback(async () => {
    if (chargeRef.current) return;
    chargeRef.current = true;
    try {
      await charge();
    } finally {
      chargeRef.current = false;
    }
  }, [charge]);

  return (
    <ScrollView keyboardShouldPersistTaps="handled" style={{ flex: 1, backgroundColor: COLORS.bg }} contentContainerStyle={{ paddingTop: insets.top + 4, paddingBottom: 120 }}>
      <ScreenHeader
        title="Fast Billing"
        subtitle={store.t('billIn10')}
        badge={<Sticker text={`CART (${lines.reduce((s, l) => s + l.qty, 0)})`} variant="black" />}
        right={
          <Pressable
            onPress={() => speakOrNotify(`Total ${inr(calc.total)}. ${store.lang === 'hi' ? amountInWordsHi(calc.total) : amountInWordsEn(calc.total)}`, store.lang, (m) => store.toast(m))}
            style={{
              width: 48, height: 48, borderRadius: 13, borderWidth: 3, borderColor: COLORS.black,
              backgroundColor: COLORS.white, alignItems: 'center', justifyContent: 'center',
              shadowColor: COLORS.black, shadowOffset: { width: 3, height: 3 }, shadowOpacity: 1, shadowRadius: 0, elevation: 2,
            }}
          >
            <Text style={{ fontSize: 20 }}>🔊</Text>
          </Pressable>
        }
      />

      <View style={{ paddingHorizontal: 16, gap: 12 }}>
        {/* Customer */}
        <NBCard style={{ flexDirection: 'row', alignItems: 'center', gap: 12, padding: 12 }}>
          <AvatarTile name={customer?.name || 'Walk-in Customer'} />
          <View style={{ flex: 1 }}>
            <Text style={{ fontFamily: F.bodyBlack, fontSize: 15, color: COLORS.black }} numberOfLines={1}>
              {customer ? customer.name : 'Walk-in Customer'}
            </Text>
            <Text style={{ fontFamily: F.body, fontSize: 12, color: COLORS.muted }}>
              {customer ? `${customer.phone || 'no phone'} · ${customer.type}${customer.dueBalance > 0 ? ` · due ${inr(customer.dueBalance)}` : ''}` : 'Cash bill · add a customer for udhaar'}
            </Text>
          </View>
          <NBButton title="Change" variant="lime" onPress={() => { setCustOpen(true); void listCustomers(custSearch).then(setCustList); }} style={{ paddingVertical: 9, minHeight: 44 }} />
        </NBCard>

        {/* Add actions */}
        <NBButton
          title="⌗ ADD ITEMS BY SCAN"
          onPress={addByScan}
          style={{ minHeight: 62 }}
          textStyle={{ fontSize: 17 }}
        />
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <NBButton title="⌕ Search add" variant="black" onPress={() => { setItemOpen(true); void searchItems(''); }} style={{ flex: 1 }} />
          <NBButton title="▤ Bulk scan" variant="white" onPress={() => store.navigate('BulkScan', { mode: 'bill' })} style={{ flex: 1 }} />
        </View>

        {/* Lines */}
        {lines.length === 0 ? (
          <EmptyState
            stickerText="CART EMPTY" art="cart"
            title="Bill is empty — ₹0"
            message="Scan a part, search the shelf, or bulk-scan a stack of boxes. Oversell is guarded: you can never bill more than stock."
            actionLabel="⌗ Scan & add first part"
            onAction={addByScan}
          />
        ) : (
          <NBCard style={{ padding: 8 }}>
            {lines.map((l, idx) => (
              <View key={l.item.id} style={{
                flexDirection: 'row', gap: 10, alignItems: 'center', paddingVertical: 10, paddingHorizontal: 6,
                borderBottomWidth: idx < lines.length - 1 ? 2 : 0, borderBottomColor: COLORS.borderSoft,
              }}>
                <ItemPhoto item={l.item} size={56} />
                <View style={{ flex: 1 }}>
                  <Text style={{ fontFamily: F.bodyBlack, fontSize: 14, color: COLORS.black }} numberOfLines={1}>{l.item.name}</Text>
                  <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>
                    {l.item.sku} · {inr(l.item.sellingPrice)} · {l.item.qty} in stock
                  </Text>
                  <Text style={{ fontFamily: F.black, fontSize: 14, color: COLORS.black }}>{inr((l.rate !== undefined ? l.rate : l.item.sellingPrice) * l.qty)}</Text>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 4 }}>
                    <Text style={{ fontFamily: F.bodyBlack, fontSize: 10, color: COLORS.purple }}>RATE ₹</Text>
                    <View style={{ width: 92 }}>
                      <NBInput
                        value={l.rate !== undefined ? String(l.rate) : ''}
                        placeholder={String(l.item.sellingPrice)}
                        keyboardType="decimal-pad"
                        onChangeText={(t) => {
                          const n = parseFloat(t.replace(/[^0-9.]/g, ''));
                          store.setCartRate(l.item.id, t.trim() === '' || isNaN(n) ? undefined : n);
                        }}
                      />
                    </View>
                    {l.rate !== undefined && l.rate !== l.item.sellingPrice ? (
                      <Text style={{ fontFamily: F.bodyBold, fontSize: 10, color: COLORS.purple }}>≠ list {inr(l.item.sellingPrice)}</Text>
                    ) : null}
                  </View>
                </View>
                <QtyStepper
                  value={l.qty}
                  min={0}
                  max={l.item.qty}
                  onChange={(n) => (n <= 0 ? store.removeFromCart(l.item.id) : store.setCartQty(l.item.id, n))}
                />
                <Pressable
                  onPress={() => store.removeFromCart(l.item.id)}
                  style={{
                    width: 38, height: 38, borderRadius: 10, borderWidth: 2.5, borderColor: COLORS.black,
                    backgroundColor: COLORS.red, alignItems: 'center', justifyContent: 'center',
                  }}
                >
                  <Text style={{ fontFamily: F.black, fontSize: 13, color: COLORS.white }}>🗑</Text>
                </Pressable>
              </View>
            ))}
            <Pressable onPress={() => { store.clearCart(); setDiscountStr(''); setPaidStr(''); }} style={{ alignSelf: 'flex-end', padding: 8 }}>
              <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.red }}>{store.t('clearCart')} ✕</Text>
            </Pressable>
          </NBCard>
        )}

        {/* Discount + GST toggles */}
        {lines.length > 0 ? (
          <>
            <NBCard>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.black }}>DISCOUNT</Text>
                <View style={{ flexDirection: 'row', gap: 6 }}>
                  <Chip label="₹ Flat" selected={!discountIsPct} onPress={() => setDiscountIsPct(false)} small />
                  <Chip label="% Off" selected={discountIsPct} onPress={() => setDiscountIsPct(true)} small />
                </View>
              </View>
              <NBInput value={discountStr} onChangeText={setDiscountStr} placeholder={discountIsPct ? 'e.g. 10 (% off subtotal)' : 'e.g. 200 (₹ off)'} keyboardType="decimal-pad" />
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 12 }}>
                <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.black }}>GST TYPE</Text>
                <View style={{ flexDirection: 'row', gap: 6 }}>
                  <Chip label="Intra · CGST+SGST" selected={intra} onPress={() => setIntra(true)} small />
                  <Chip label="Inter · IGST" selected={!intra} onPress={() => setIntra(false)} small />
                </View>
              </View>
            </NBCard>

            {/* Totals */}
            <View style={{
              borderWidth: 3, borderColor: COLORS.black, borderRadius: 16, backgroundColor: COLORS.white, padding: 14,
              shadowColor: COLORS.black, shadowOffset: { width: 4, height: 4 }, shadowOpacity: 1, shadowRadius: 0, elevation: 3,
            }}>
              <TotalRow label="Subtotal" value={inr(calc.subtotal)} />
              <TotalRow label="Discount" value={`− ${inr(calc.discount)}`} accent />
              <TotalRow label="Taxable value" value={inr(calc.taxableTotal)} />
              {intra ? (
                <>
                  <TotalRow label="CGST" value={inr(calc.cgst)} />
                  <TotalRow label="SGST" value={inr(calc.sgst)} />
                </>
              ) : (
                <TotalRow label="IGST" value={inr(calc.igst)} />
              )}
              <View style={{
                backgroundColor: COLORS.black, borderRadius: 12, paddingHorizontal: 14, paddingVertical: 12,
                flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 10,
              }}>
                <Text style={{ fontFamily: F.black, fontSize: 16, color: COLORS.lime }}>TOTAL</Text>
                <Text style={{ fontFamily: F.black, fontSize: 26, color: COLORS.lime }}>{inr(calc.total)}</Text>
              </View>
              <Text style={{ fontFamily: F.body, fontSize: 12, color: COLORS.muted, fontStyle: 'italic', marginTop: 8 }}>
                {words}
              </Text>
            </View>

            {/* Payment */}
            <NBCard>
              <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.black }}>PAYMENT MODE</Text>
              <View style={{ marginTop: 8 }}>
                <Segmented
                  options={[
                    { value: 'UPI', label: 'UPI' },
                    { value: 'Cash', label: 'Cash' },
                    { value: 'Card', label: 'Card' },
                    { value: 'Credit', label: 'Credit' },
                  ]}
                  value={payMode}
                  onChange={(v) => {
                    setPayMode(v);
                    if (v === 'Credit') setPaidStr('0');
                    if (v !== 'Credit' && paidStr === '0') setPaidStr('');
                  }}
                />
              </View>
              <View style={{ marginTop: 10 }}>
                <NBInput
                  label="Paid now ₹ (blank = full payment)"
                  value={paidStr}
                  onChangeText={setPaidStr}
                  placeholder={String(calc.total)}
                  keyboardType="decimal-pad"
                />
              </View>
              <View style={{ marginTop: 10 }}>
                <NBInput
                  label="Customer GSTIN (optional — printed on invoice)"
                  value={customerGstin}
                  onChangeText={(t) => setCustomerGstin(t.toUpperCase())}
                  placeholder="e.g. 27AAXCS1234F1Z5"
                  autoCapitalize="characters"
                />
              </View>
              <View style={{ flexDirection: 'row', gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
                <Sticker text={`${statusPreview.toUpperCase()}`} variant={statusPreview === 'Paid' ? 'lime' : statusPreview === 'Partial' ? 'purple' : 'black'} />
                <Text style={{ fontFamily: F.bodyBold, fontSize: 13, color: COLORS.black }}>
                  Paid {inr(calc.paid)} · Due {inr(calc.due)}
                </Text>
              </View>
              {calc.due > 0.001 && !customer ? (
                <View style={{ marginTop: 12, gap: 8, borderTopWidth: 2, borderTopColor: COLORS.borderSoft, paddingTop: 12 }}>
                  <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.red }}>
                    DUE GOES TO KHATA — CUSTOMER NAME + MOBILE REQUIRED
                  </Text>
                  <NBInput label="Customer name *" value={quickName} onChangeText={setQuickName} placeholder="Who is taking this on udhaar?" />
                  <NBInput label="Mobile (10-digit) *" value={quickPhone} onChangeText={setQuickPhone} placeholder="98XXXXXXXX" keyboardType="phone-pad" />
                  <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>
                    Or tap Change above to pick an existing khata customer before charging.
                  </Text>
                </View>
              ) : null}
            </NBCard>

            <NBButton
              title={`CHARGE ${inr(calc.total)} →`}
              loading={charging}
              onPress={() => void chargeOnce()}
            />
            <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted, textAlign: 'center' }}>
              Invoice number HSH-#### auto-generates · stock decreases immediately · PDF + WhatsApp on the next screen.
            </Text>
          </>
        ) : null}
      </View>

      {/* Customer picker */}
      <ModalSheet visible={custOpen} onClose={() => setCustOpen(false)} title="Customer">
        <View style={{ gap: 10 }}>
          <NBButton title="Walk-in Customer (cash bill)" variant="white" onPress={() => { setCustomer(null); setCustOpen(false); }} />
          <NBInput value={custSearch} onChangeText={(v) => { setCustSearch(v); void listCustomers(v).then(setCustList); }} placeholder="Search name / mobile…" />
          <ScrollView keyboardShouldPersistTaps="handled" style={{ maxHeight: 240 }}>
            {custList.map((c) => (
              <Pressable key={c.id} onPress={() => { setCustomer(c); setCustOpen(false); }} style={{ marginBottom: 8 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, borderWidth: 3, borderColor: COLORS.black, borderRadius: 13, backgroundColor: COLORS.white, padding: 10 }}>
                  <AvatarTile name={c.name} size={40} />
                  <View style={{ flex: 1 }}>
                    <Text style={{ fontFamily: F.bodyBlack, fontSize: 14, color: COLORS.black }}>{c.name}</Text>
                    <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>{c.phone} · {c.type}</Text>
                  </View>
                  {c.dueBalance > 0 ? <Sticker text={`${inr(c.dueBalance)} DUE`} variant="purple" /> : <Sticker text="CLEAR" variant="lime" />}
                </View>
              </Pressable>
            ))}
            {custList.length === 0 ? <Text style={{ fontFamily: F.body, color: COLORS.muted }}>No customers match. Create one below.</Text> : null}
          </ScrollView>
          <Text style={{ fontFamily: F.black, fontSize: 14, color: COLORS.black }}>＋ New customer</Text>
          <NBInput label="Name *" value={newCustName} onChangeText={setNewCustName} placeholder="Customer / garage name" />
          <NBInput label="Mobile" value={newCustPhone} onChangeText={setNewCustPhone} placeholder="10-digit mobile" keyboardType="phone-pad" />
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            {CUSTOMER_TYPES.map((tp) => <Chip key={tp} label={tp} selected={newCustType === tp} onPress={() => setNewCustType(tp)} small />)}
          </View>
          <NBButton title="Create & select" disabled={!newCustName.trim()} onPress={async () => {
            const created = await createCustomer(
              { name: newCustName.trim(), phone: newCustPhone.trim(), type: newCustType },
              store.user?.name || 'Owner',
            );
            setCustomer(created);
            setNewCustName(''); setNewCustPhone('');
            setCustOpen(false);
            store.bump();
            store.toast('Customer added');
          }} />
        </View>
      </ModalSheet>

      {/* Item search picker */}
      <ModalSheet visible={itemOpen} onClose={() => setItemOpen(false)} title="Add to bill">
        <View style={{ gap: 10 }}>
          <View style={{ flexDirection: 'row', gap: 8, alignItems: 'flex-end' }}>
            <View style={{ flex: 1 }}>
              <NBInput value={itemSearch} onChangeText={(v) => void searchItems(v)} placeholder="Search name, SKU, OEM, car…" autoFocus />
            </View>
            <Pressable
              onPress={() => Alert.alert('Voice search', voiceSearchInfo())}
              style={{
                width: 52, height: 52, borderRadius: 14, borderWidth: 3, borderColor: COLORS.black,
                backgroundColor: COLORS.white, alignItems: 'center', justifyContent: 'center',
                shadowColor: COLORS.black, shadowOffset: { width: 3, height: 3 }, shadowOpacity: 1, shadowRadius: 0, elevation: 2,
              }}
            >
              <Text style={{ fontSize: 20 }}>🎤</Text>
            </Pressable>
          </View>
          <ScrollView keyboardShouldPersistTaps="handled" style={{ maxHeight: 420 }}>
            {itemResults.map((it) => (
              <View key={it.id} style={{
                flexDirection: 'row', alignItems: 'center', gap: 10, borderWidth: 3, borderColor: COLORS.black,
                borderRadius: 13, backgroundColor: COLORS.white, padding: 10, marginBottom: 8,
              }}>
                <ItemPhoto item={it} size={52} />
                <View style={{ flex: 1 }}>
                  <Text style={{ fontFamily: F.bodyBlack, fontSize: 14, color: COLORS.black }} numberOfLines={1}>{it.name}</Text>
                  <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>
                    {it.sku} · {inr(it.sellingPrice)} · {it.qty} pcs
                  </Text>
                </View>
                <NBButton
                  title="+ Add"
                  disabled={it.qty <= 0}
                  onPress={() => { store.addToCart(it.id, 1); store.toast(`${it.name} added`); }}
                  style={{ paddingVertical: 8, minHeight: 42 }}
                />
              </View>
            ))}
            {itemResults.length === 0 ? (
              <Text style={{ fontFamily: F.bodyBold, color: COLORS.muted, paddingVertical: 12 }}>
                Nothing in stock matches. Inventory starts at a true 0 — add the part first, then bill it.
              </Text>
            ) : null}
          </ScrollView>
          <NBButton title="Done" variant="black" onPress={() => setItemOpen(false)} />
        </View>
      </ModalSheet>
    </ScrollView>
  );
}

function TotalRow({ label, value, accent }: { label: string; value: string; accent?: boolean }) {
  return (
    <View style={{ flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 3 }}>
      <Text style={{ fontFamily: F.bodyBold, fontSize: 13, color: COLORS.muted }}>{label}</Text>
      <Text style={{
        fontFamily: F.bodyBlack, fontSize: 13, color: accent ? COLORS.purple : COLORS.black,
      }}>{value}</Text>
    </View>
  );
}

