// (5) Billing — scan/search/bulk add, plain price × qty − discount totals,
// amount in words, UPI/Cash/Card/Credit, lime Create Invoice action.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Image, Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  AvatarTile, Chip, EmptyState, F, ItemPhoto, ModalSheet, NBButton, NBCard, NBInput,
  QtyStepper, ScreenHeader, Segmented, Sticker,
} from '../components';
import { COLORS } from '../constants';
import { copyAndDescribe, primaryCopyTarget } from '../copyCode';
import { useStore } from '../store';
import {
  addItem, createCustomer, createInvoice, getItem, getItemByCode, listCustomers, searchItemsSimple,
} from '../db';
import { amountInWordsEn, amountInWordsHi, inr, parseMoney, parseQty, round2 } from '../format';
import { billingAddOns, NO_SUGGESTIONS_TEXT } from '../suggest';
import { getSuggestionCandidates, type SuggestionCandidateRow } from '../dbBusiness';
import { can, denyReason } from '../roles';
import type { Customer, Item } from '../types';
import { CUSTOMER_TYPES } from '../constants';
import { plainBillTotal } from '../features';
import { ocrFieldsToDraft, smartOcrCatalogueDraft } from '../smartOcr';
import {
  SmartOcrCandidates, SmartOcrCaptureButtons, SmartOcrFieldsReview,
  SmartOcrManualEntry, SmartOcrScriptChips, SmartOcrStatus, useSmartOcrFlow,
} from './SmartOcr';

export function BillingScreen() {
  const store = useStore();
  const insets = useSafeAreaInsets();
  const [itemsById, setItemsById] = useState<Map<string, Item>>(new Map());
  const [customer, setCustomer] = useState<Customer | null>(null);
  const [discountStr, setDiscountStr] = useState('');
  const [discountIsPct, setDiscountIsPct] = useState(false);
  const [paidStr, setPaidStr] = useState('');
  const [payMode, setPayMode] = useState('UPI');
  const [charging, setCharging] = useState(false);

  const [custOpen, setCustOpen] = useState(false);
  const [custSearch, setCustSearch] = useState('');
  const [custList, setCustList] = useState<Customer[]>([]);
  const [newCustName, setNewCustName] = useState('');
  const [newCustPhone, setNewCustPhone] = useState('');
  const [newCustType, setNewCustType] = useState('Retail');

  const [ocrOpen, setOcrOpen] = useState(false);
  const ocr = useSmartOcrFlow({ apiKey: store.settings?.ocrApiKey || '', catalogueFilters: store.catalogueFilters });
  const [ocrQtyStr, setOcrQtyStr] = useState('1');
  const [ocrPriceStr, setOcrPriceStr] = useState('');
  const [ocrCostStr, setOcrCostStr] = useState('');
  const [ocrBusy, setOcrBusy] = useState(false);

  const [itemOpen, setItemOpen] = useState(false);
  const [itemSearch, setItemSearch] = useState('');
  const [itemResults, setItemResults] = useState<Item[]>([]);

  // Sunny suggestions: additive only — they never hide or reorder a match and
  // never touch a bill line. Ranked from this phone's own sales history.
  const [suggestions, setSuggestions] = useState<Array<{ id: string; name: string; reason: string }>>([]);
  const [suggestBusy, setSuggestBusy] = useState(false);

  const [quickName, setQuickName] = useState('');
  const [quickPhone, setQuickPhone] = useState('');

  const loadCartItems = useCallback(async () => {
    const map = new Map<string, Item>();
    for (const l of store.cart) {
      const it = await getItem(l.itemId);
      if (it) map.set(it.id, it);
    }
    setItemsById(map);
  }, [store.cart]);

  useEffect(() => { void loadCartItems(); }, [loadCartItems, store.version]);

  useEffect(() => {
    let alive = true;
    (async () => {
      if (!store.cart.length) { if (alive) setSuggestions([]); return; }
      setSuggestBusy(true);
      try {
        const candidates: SuggestionCandidateRow[] = await getSuggestionCandidates(150);
        const inCart = new Set(store.cart.map((l) => l.itemId));
        const seeds = store.cart
          .map((l) => itemsById.get(l.itemId))
          .filter((it): it is Item => !!it)
          .map((it) => ({ id: it.id, name: it.name, category: it.category, brand: it.brand, fitModels: String(it.model || '').split(',').map((m) => m.trim()).filter(Boolean) }));
        if (!seeds.length) { if (alive) setSuggestions([]); return; }
        const out = billingAddOns(
          store.cart.map((l) => ({ itemId: l.itemId, name: itemsById.get(l.itemId)?.name, category: itemsById.get(l.itemId)?.category })),
          candidates,
          3,
        ).filter((sg) => !inCart.has(sg.id));
        if (alive) setSuggestions(out.map((sg) => ({ id: sg.id, name: sg.name, reason: sg.reason })));
      } catch {
        if (alive) setSuggestions([]);
      } finally {
        if (alive) setSuggestBusy(false);
      }
    })();
    return () => { alive = false; };
  }, [store.cart, itemsById]);

  const lines = useMemo(() => {
    const out: Array<{ item: Item; qty: number; rate?: number }> = [];
    for (const l of store.cart) {
      const item = itemsById.get(l.itemId);
      if (item) out.push({ item, qty: l.qty, rate: l.rate });
      else out.push({ item: null as any, qty: l.qty, rate: l.rate });
    }
    return out.filter((l) => l.item);
  }, [store.cart, itemsById]);

  // Plain billing math only: total = Σ(price × qty) − discount.
  const calc = useMemo(() => {
    const unitOf = (l: { item: Item; rate?: number }) => (l.rate !== undefined ? l.rate : l.item.sellingPrice);
    let subtotal = 0;
    for (const l of lines) subtotal = round2(subtotal + unitOf(l) * l.qty);
    const discInput = Math.max(0, parseMoney(discountStr));
    const rawDiscount = discountIsPct ? round2((subtotal * discInput) / 100) : discInput;
    const discount = Math.min(round2(rawDiscount), subtotal);
    const total = round2(subtotal - discount);
    const paid = paidStr.trim() === '' ? total : Math.min(Math.max(0, parseMoney(paidStr)), total);
    const due = round2(total - paid);
    return { subtotal, discount, total, paid, due };
  }, [lines, discountStr, discountIsPct, paidStr]);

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
          store.navigate('CodeLookup', { code });
          store.toast('New code — fetching real details before billing…');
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

  // ── Smart photo OCR (Billing): capture → auto-read → match → REVIEW ──
  // addToCart is called ONLY inside confirmOcrToBill below — capturing or
  // reading a label never touches the bill.
  const ocrSelectedId = ocr.selectedCandidateId;
  useEffect(() => {
    const c = (ocr.match?.candidates || []).find((x) => x.id === ocrSelectedId) || null;
    if (!c) return;
    const hint = ocr.fields?.quantityHint || 1;
    const available = c.kind === 'stock' ? Math.max(0, (c.qty ?? 0) - (store.cart.find((l) => l.itemId === c.id)?.qty || 0)) : hint;
    setOcrQtyStr(String(c.kind === 'stock' ? Math.max(1, Math.min(hint, available || 1)) : hint));
    setOcrPriceStr(c.price > 0 ? String(c.price) : (ocr.fields?.priceHint ? String(ocr.fields.priceHint) : ''));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ocrSelectedId]);

  const ocrSel = ocr.selectedCandidate;
  const ocrQtyN = parseQty(ocrQtyStr);
  const ocrPriceN = ocrPriceStr.trim() === '' ? 0 : parseMoney(ocrPriceStr);
  const ocrLineTotal = plainBillTotal([{ price: ocrPriceN, qty: ocrQtyN }]);
  const ocrProjectedTotal = plainBillTotal([{ price: round2(calc.subtotal + ocrLineTotal), qty: 1 }], calc.discount);
  const ocrInCartQty = ocrSel?.kind === 'stock' ? (store.cart.find((l) => l.itemId === ocrSel.id)?.qty || 0) : 0;
  const ocrMaxAdd = ocrSel?.kind === 'stock' ? Math.max(0, (ocrSel.qty ?? 0) - ocrInCartQty) : Number.POSITIVE_INFINITY;
  const ocrCanConfirm = !!ocrSel && ocrQtyN >= 1 && ocrQtyN <= ocrMaxAdd && !ocrBusy;

  const closeOcr = useCallback(() => {
    setOcrOpen(false);
    ocr.reset();
    setOcrCostStr('');
  }, [ocr]);

  const confirmOcrToBill = useCallback(async () => {
    const c = ocr.selectedCandidate;
    if (!c || ocrBusy) return;
    const qtyN = parseQty(ocrQtyStr);
    const priceN = ocrPriceStr.trim() === '' ? 0 : parseMoney(ocrPriceStr);
    if (qtyN < 1) { store.toast('Enter a quantity of at least 1'); return; }
    setOcrBusy(true);
    try {
      if (c.kind === 'stock' && c.item) {
        const fresh = await getItem(c.item.id);
        if (!fresh) throw new Error('This stock item no longer exists — re-check the label.');
        const inCart = store.cart.find((l) => l.itemId === fresh.id)?.qty || 0;
        if (qtyN > fresh.qty - inCart) {
          store.toast(`Only ${Math.max(0, fresh.qty - inCart)} more pcs of ${fresh.name} can be billed`);
          return;
        }
        // THE confirm gate: the cart changes only here, after review.
        store.addToCart(fresh.id, qtyN);
        if (Math.abs(priceN - fresh.sellingPrice) > 0.001) store.setCartRate(fresh.id, priceN);
        store.toast(`${fresh.name} ×${qtyN} added to bill`);
      } else if (c.part) {
        const draft = smartOcrCatalogueDraft(c);
        if (!draft) throw new Error('Catalogue draft unavailable — try again.');
        const created = await addItem({
          name: draft.name || c.title,
          sku: draft.sku || c.partNumber || c.oem || c.barcode || 'OCR-PART',
          oem: draft.oem || c.oem, barcode: draft.barcode || c.barcode,
          brand: draft.brand || c.brand, category: draft.category || c.category,
          carFitment: draft.fitment || c.fitment,
          purchasePrice: parseMoney(ocrCostStr),
          sellingPrice: priceN,
          mrp: draft.mrp || c.mrp || 0,
          hsn: draft.hsn, subCategory: draft.subCategory, unit: draft.unit || 'pcs',
          make: draft.make, model: draft.model, year: draft.year,
          photoUri: ocr.photoUri || undefined,
          notes: [draft.notes, `Added from Billing label photo (${ocr.ocrSourceLabel || 'OCR'} read) — checked at the till.`].filter(Boolean).join(' · '),
        }, qtyN, store.user?.name || 'Owner');
        store.addToCart(created.id, qtyN);
        store.toast(`${created.name} saved to stock ×${qtyN} & added to bill`);
      } else {
        return;
      }
      closeOcr();
      store.bump();
      void loadCartItems();
    } catch (e: any) {
      Alert.alert('Could not add to bill', e?.message || 'Try again');
    } finally {
      setOcrBusy(false);
    }
  }, [ocr, ocrBusy, ocrQtyStr, ocrPriceStr, ocrCostStr, store, closeOcr, loadCartItems]);

  const openOcrManualAddPart = useCallback(() => {
    if (!ocr.fields) return;
    setOcrOpen(false);
    store.navigate('AddPart', { lookupDraft: ocrFieldsToDraft(ocr.fields, ocr.photoUri) });
  }, [ocr.fields, ocr.photoUri, store]);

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
        lines: lines.map((l) => ({ itemId: l.item.id, qty: l.qty, price: l.rate })),
        discount: calc.discount,
        paidAmount: calc.paid,
        paymentMode: calc.due > 0 && calc.paid === 0 ? 'Credit' : payMode,
        user: store.user?.name || 'Owner',
      });
      store.clearCart();
      setDiscountStr('');
      setPaidStr('');
      setQuickName('');
      setQuickPhone('');
      store.bump();
      store.toast(`Invoice ${inv.invoiceNo} created`);
      store.navigate('InvoiceView', { invoiceId: inv.id, justCreated: true });
    } catch (e:any) {
      Alert.alert('Could not charge', e?.message || 'Try again');
    } finally {
      setCharging(false);
    }
  }, [lines, customer, calc, quickName, quickPhone, payMode, store, loadCartItems]);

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
    <ScrollView keyboardShouldPersistTaps="handled" style={{ flex: 1, backgroundColor: COLORS.bg }} contentContainerStyle={{ paddingTop: insets.top + 4, paddingBottom: insets.bottom + 86 }}>
      <ScreenHeader
        title="Billing"
        subtitle={store.t('billIn10')}
        badge={<Sticker text={`CART (${lines.reduce((s, l) => s + l.qty, 0)})`} variant="black" />}
      />

      <View style={{ paddingHorizontal: 16, gap: 12 }}>
        {/* Customer */}
        <NBCard style={{ flexDirection: 'row', alignItems: 'center', gap: 12, padding: 12 }}>
          <AvatarTile name={customer?.name || 'Walk-in Customer'} />
          <View style={{ flex: 1 }}>
            <Text style={{ fontFamily: F.bodyBlack, fontSize: 15, color: COLORS.black }} adjustsFontSizeToFit minimumFontScale={0.8}>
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
        <NBButton
          title="📷 Photo / OCR — add by label"
          variant="white"
          onPress={() => setOcrOpen(true)}
          accessibilityLabel="Add item by photographing its label"
        />
        <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>
          Photo → auto OCR → match → you review qty + price, then Confirm adds it to this bill. Nothing is billed from the photo alone.
        </Text>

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
            {lines.map((l, idx) => {
              const rate = l.rate !== undefined ? l.rate : l.item.sellingPrice;
              return (
              <View key={l.item.id} style={{
                paddingVertical: 10, paddingHorizontal: 6,
                borderBottomWidth: idx < lines.length - 1 ? 1 : 0, borderBottomColor: COLORS.borderSoft,
              }}>
                {/* Bug 3: name + prices get the FULL row width; controls move
                    to their own row below so the stepper/photo can never
                    crush the text column into one-letter-per-line. */}
                <View style={{ flexDirection: 'row', gap: 10, alignItems: 'flex-start' }}>
                  <ItemPhoto item={l.item} size={56} />
                  <View style={{ flex: 1 }}>
                    <Text style={{ fontFamily: F.bodyBlack, fontSize: 14, color: COLORS.black }}>{l.item.name}</Text>
                    {/* v1.2.8 (item G): long-press the SKU line to copy it, with a
                        toast naming the value (paste into WhatsApp / supplier site). */}
                    <Pressable
                      onLongPress={() => {
                        const target = primaryCopyTarget({ sku: l.item.sku });
                        void copyAndDescribe(target).then((r) => store.toast(r.toast)).catch(() => undefined);
                      }}
                      delayLongPress={400}
                      accessibilityLabel={`Copy SKU ${l.item.sku || ''}`.trim()}
                    >
                      <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted, marginTop: 2 }}>
                        {l.item.sku} · {inr(rate)} · {l.item.qty} in stock
                      </Text>
                    </Pressable>
                    <Text style={{ fontFamily: F.black, fontSize: 14, color: COLORS.black, marginTop: 2 }}>{inr(rate * l.qty)}</Text>
                  </View>
                </View>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 8 }}>
                  <Text style={{ fontFamily: F.bodyBold, fontSize: 10, color: COLORS.muted }}>RATE ₹</Text>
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
                    <Text style={{ fontFamily: F.bodyBold, fontSize: 10, color: COLORS.muted, flexShrink: 1 }}>≠ list {inr(l.item.sellingPrice)}</Text>
                  ) : null}
                  <View style={{ flex: 1 }} />
                  <QtyStepper
                    value={l.qty}
                    min={0}
                    max={l.item.qty}
                    onChange={(n) => (n <= 0 ? store.removeFromCart(l.item.id) : store.setCartQty(l.item.id, n))}
                  />
                  <Pressable
                    onPress={() => store.removeFromCart(l.item.id)}
                    style={{
                      width: 38, height: 38, borderRadius: 16, borderWidth: 1, borderColor: COLORS.borderSoft,
                      backgroundColor: COLORS.white, alignItems: 'center', justifyContent: 'center',
                    }}
                  >
                    <Text style={{ fontFamily: F.black, fontSize: 13, color: COLORS.red }}>✕</Text>
                  </Pressable>
                </View>
              </View>
              );
            })}
            <Pressable onPress={() => { store.clearCart(); setDiscountStr(''); setPaidStr(''); }} style={{ alignSelf: 'flex-end', padding: 8 }}>
              <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.red }}>{store.t('clearCart')} ✕</Text>
            </Pressable>
          </NBCard>
        )}

        {/* Discount */}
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
            </NBCard>

            {/* Invoice totals card — plain total, lime Create Invoice below */}
            <View style={{
              borderWidth: 1, borderColor: COLORS.borderSoft, borderRadius: 16, backgroundColor: COLORS.white, padding: 14,
            }}>
              <TotalRow label="Subtotal" value={inr(calc.subtotal)} />
              <TotalRow label="Discount" value={`− ${inr(calc.discount)}`} accent />
              <View style={{ borderTopWidth: 1, borderTopColor: COLORS.borderSoft, marginTop: 8, paddingTop: 8 }}>
                <View style={{
                  backgroundColor: COLORS.lime, borderRadius: 16, paddingHorizontal: 14, paddingVertical: 12,
                  flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center',
                }}>
                  <Text style={{ fontFamily: F.black, fontSize: 15, color: COLORS.black }}>TOTAL</Text>
                  <Text style={{ fontFamily: F.black, fontSize: 26, color: COLORS.black }} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.65}>{inr(calc.total)}</Text>
                </View>
              </View>
              <Text style={{ fontFamily: F.body, fontSize: 12, color: COLORS.muted, fontStyle: 'italic', marginTop: 8 }}>
                {words}
              </Text>
            </View>

            {/* Sunny suggestions — additive, explainable, never in the way */}
            <NBCard style={{ gap: 8 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.black }}>SUNNY SUGGESTS</Text>
                <Text style={{ fontFamily: F.body, fontSize: 10, color: COLORS.muted }}>also used in this job</Text>
              </View>
              {suggestions.length === 0 ? (
                <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>
                  {suggestBusy ? 'Checking your past bills…' : NO_SUGGESTIONS_TEXT}
                </Text>
              ) : suggestions.map((sg) => (
                <Pressable key={sg.id} onPress={async () => {
                  const it = await getItem(sg.id);
                  if (!it) { store.toast('That part is no longer in stock'); return; }
                  if (it.qty <= 0) { store.toast(`${it.name} is out of stock`); return; }
                  store.addToCart(it.id, 1);
                  store.toast(`${it.name} added`);
                }}>
                  <View style={{
                    flexDirection: 'row', alignItems: 'center', gap: 10, borderWidth: 1,
                    borderColor: COLORS.borderSoft, borderRadius: 13, backgroundColor: COLORS.white, padding: 10,
                  }}>
                    <View style={{ flex: 1 }}>
                      <Text style={{ fontFamily: F.bodyBlack, fontSize: 13, color: COLORS.black }} numberOfLines={1}>＋ {sg.name}</Text>
                      <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }} numberOfLines={1}>{sg.reason}</Text>
                    </View>
                  </View>
                </Pressable>
              ))}
            </NBCard>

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
              <View style={{ flexDirection: 'row', gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
                <Sticker text={`${statusPreview.toUpperCase()}`} variant={statusPreview === 'Paid' ? 'lime' : statusPreview === 'Partial' ? 'purple' : 'black'} />
                <Text style={{ fontFamily: F.bodyBold, fontSize: 13, color: COLORS.black }}>
                  Paid {inr(calc.paid)} · Due {inr(calc.due)}
                </Text>
              </View>
              {calc.due > 0.001 && !customer ? (
                <View style={{ marginTop: 12, gap: 8, borderTopWidth: 1, borderTopColor: COLORS.borderSoft, paddingTop: 12 }}>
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
              title="Create Invoice"
              variant="lime"
              loading={charging}
              onPress={() => void chargeOnce()}
              accessibilityLabel={`Create invoice for ${inr(calc.total)}`}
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
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, borderWidth: 1, borderColor: COLORS.borderSoft, borderRadius: 16, backgroundColor: COLORS.white, padding: 10 }}>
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
          </View>
          <ScrollView keyboardShouldPersistTaps="handled" style={{ maxHeight: 420 }}>
            {itemResults.map((it) => (
              <View key={it.id} style={{
                flexDirection: 'row', alignItems: 'center', gap: 10, borderWidth: 1, borderColor: COLORS.borderSoft,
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

      {/* Smart photo OCR picker + review (confirm-gated; see confirmOcrToBill) */}
      <ModalSheet visible={ocrOpen} onClose={closeOcr} title="Photo / OCR — add to bill">
        <View style={{ gap: 12 }}>
          <Text style={{ fontFamily: F.body, fontSize: 12, color: COLORS.muted }}>
            Take or pick a label photo — Hashmi reads it on-device first (ML Kit; OCR.space only as a labelled fallback if that finds nothing), extracts OEM/brand/part/fitment, and matches your stock + the offline catalogue. Check the fields, tap a candidate, set qty + price, then Confirm. The bill changes only on Confirm.
          </Text>
          <SmartOcrCaptureButtons onCapture={(k) => void ocr.capture(k)} disabled={ocr.busy !== '' || ocrBusy} />
          <SmartOcrScriptChips script={ocr.script} onChange={ocr.setScript} />
          {ocr.photoUri ? (
            <Image source={{ uri: ocr.photoUri }} style={{ width: '100%', height: 150, borderRadius: 16, backgroundColor: COLORS.bg }} resizeMode="cover" />
          ) : null}
          <SmartOcrStatus busy={ocr.busy} error={ocr.error} sourceLabel={ocr.ocrSourceLabel} quality={ocr.photoQuality} onRetry={() => void ocr.retry()} retryDisabled={ocrBusy} />
          {ocr.fields ? (
            <>
              <SmartOcrFieldsReview fields={ocr.fields} onChange={ocr.updateFields} />
              <NBButton title="Re-check with edited fields →" variant="white" disabled={ocr.busy !== '' || ocrBusy} onPress={ocr.rematchFields} />
            </>
          ) : null}
          <SmartOcrManualEntry value={ocr.manualText} onChangeText={ocr.setManualText} onRematch={ocr.rematchManual} disabled={ocr.busy !== '' || ocrBusy} />
          {ocr.match?.candidates.length ? (
            <>
              <SmartOcrCandidates candidates={ocr.match.candidates} selectedId={ocr.selectedCandidateId} onSelect={ocr.setSelectedCandidateId} />
              {ocrSel ? (
                <View style={{ gap: 8 }}>
                  <Text style={{ fontFamily: F.bodyBold, fontSize: 12, color: COLORS.black }} numberOfLines={2}>
                    Selected: {ocrSel.title} · {ocrSel.assessment.level} confidence
                  </Text>
                  {ocrSel.kind === 'stock' ? (
                    <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>
                      {ocrSel.qty ?? 0} in stock{ocrInCartQty ? ` · ${ocrInCartQty} already on this bill` : ''} · max {ocrMaxAdd} more can be billed
                    </Text>
                  ) : (
                    <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>
                      Not in stock yet — Confirm saves it to stock at this qty, then adds it to the bill.
                    </Text>
                  )}
                  <View style={{ flexDirection: 'row', gap: 8 }}>
                    <View style={{ flex: 1 }}>
                      <NBInput label="Qty to add" value={ocrQtyStr} onChangeText={setOcrQtyStr} keyboardType="number-pad" placeholder="1" />
                    </View>
                    <View style={{ flex: 1 }}>
                      <NBInput label="Selling price ₹" value={ocrPriceStr} onChangeText={setOcrPriceStr} keyboardType="decimal-pad" placeholder="Enter rate" />
                    </View>
                  </View>
                  {ocrSel.kind === 'catalogue' ? (
                    <NBInput label="Buy cost ₹ (new stock; blank = 0)" value={ocrCostStr} onChangeText={setOcrCostStr} keyboardType="decimal-pad" placeholder="0" />
                  ) : null}
                  {ocrPriceN <= 0 ? (
                    <Text style={{ fontFamily: F.bodyBold, fontSize: 11, color: COLORS.red }}>
                      No rate entered — this line will bill at ₹0 unless you type a price above.
                    </Text>
                  ) : null}
                  <Text style={{ fontFamily: F.bodyBold, fontSize: 12, color: COLORS.black }}>
                    This line: {inr(ocrLineTotal)} · Bill total after add: {inr(ocrProjectedTotal)} (price × qty − discount, no tax)
                  </Text>
                  <NBButton
                    title={ocrSel.kind === 'stock' ? 'Confirm — add to bill' : 'Confirm — save to stock & add to bill'}
                    variant="lime"
                    loading={ocrBusy}
                    disabled={!ocrCanConfirm}
                    onPress={() => void confirmOcrToBill()}
                    accessibilityLabel="Confirm and add selected item to bill"
                  />
                </View>
              ) : (
                <Text style={{ fontFamily: F.bodyBold, fontSize: 12, color: COLORS.muted }}>
                  Low confidence — tap the correct candidate above first. We never force a guess into your bill.
                </Text>
              )}
            </>
          ) : ocr.match && !ocr.busy ? (
            <Text style={{ fontFamily: F.body, fontSize: 12, color: COLORS.muted }}>
              No verified match in stock or the offline catalogue for that text. Retry with a clearer photo, type the label above, or enter it manually in Add Part below.
            </Text>
          ) : null}
          {ocr.fields ? (
            <NBButton title="Enter manually in Add Part →" variant="black" disabled={ocrBusy} onPress={openOcrManualAddPart} />
          ) : null}
          <NBButton title="Close" variant="white" disabled={ocrBusy} onPress={closeOcr} />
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

