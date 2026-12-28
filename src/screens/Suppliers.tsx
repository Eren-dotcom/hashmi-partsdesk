// Suppliers + Purchase Orders + receiving. Scan-aware PO lookup.

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  Chip, EmptyState, F, ModalSheet, NBButton, NBCard, NBInput, ScreenHeader, Segmented, Skeleton, Sticker,
} from '../components';
import { COLORS } from '../constants';
import { useStore } from '../store';
import {
  cancelPO, createPO, createSupplier, deleteSupplier, getItemByCode, getPOLines, getSupplierPayable,
  listPOs, listSupplierPayments, listSuppliers, recordSupplierPayment,
  receivePOLine, searchItemsSimple, updateSupplier,
} from '../db';
import { dateFmt, inr, parseMoney, parseQty } from '../format';
import { openWhatsApp } from '../services';
import type { SupplierPayment } from '../types';
import type { POLine, PurchaseOrder, Supplier } from '../types';

interface DraftLine { key: string; itemId: string; name: string; sku: string; qty: string; purchase: string; selling: string }

export function SuppliersScreen({ params }: { params: Record<string, any> }) {
  const store = useStore();
  const insets = useSafeAreaInsets();
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [pos, setPos] = useState<PurchaseOrder[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [expandedPo, setExpandedPo] = useState<string>(params.poId || '');
  const [poLines, setPoLines] = useState<Record<string, POLine[]>>({});
  const [receiveQty, setReceiveQty] = useState<Record<string, string>>({});
  const [busyKey, setBusyKey] = useState('');
  const [payables, setPayables] = useState<Record<string, number>>({});
  const [payOpen, setPayOpen] = useState(false);
  const [paySupplier, setPaySupplier] = useState<Supplier | null>(null);
  const [payAmt, setPayAmt] = useState('');
  const [payMode, setPayMode] = useState('UPI');
  const [payHistory, setPayHistory] = useState<SupplierPayment[]>([]);

  const [supOpen, setSupOpen] = useState(false);
  const [editingSup, setEditingSup] = useState<Supplier | null>(null);
  const [sName, setSName] = useState('');
  const [sPhone, setSPhone] = useState('');
  const [sGstin, setSGstin] = useState('');
  const [sAddress, setSAddress] = useState('');

  const [poSupplierId, setPoSupplierId] = useState('');
  const [draftLines, setDraftLines] = useState<DraftLine[]>([]);
  const [itemSearch, setItemSearch] = useState('');
  const [itemResults, setItemResults] = useState<any[]>([]);

  const load = useCallback(async () => {
    const [s, p] = await Promise.all([listSuppliers(), listPOs()]);
    setSuppliers(s);
    setPos(p);
    const pays = await Promise.all(s.map((su) => getSupplierPayable(su.id).catch(() => 0)));
    const pmap: Record<string, number> = {};
    s.forEach((su, i) => { pmap[su.id] = pays[i]; });
    setPayables(pmap);
    setLoaded(true);
    // Preload lines for expanded PO
    if (expandedPo && !poLines[expandedPo]) {
      setPoLines((prev) => ({ ...prev, [expandedPo]: [] }));
      const lines = await getPOLines(expandedPo);
      setPoLines((prev) => ({ ...prev, [expandedPo]: lines }));
    }
  }, [expandedPo, poLines]);

  useEffect(() => { void load(); }, [load, store.version]);

  const togglePo = useCallback(async (poId: string) => {
    if (expandedPo === poId) { setExpandedPo(''); return; }
    setExpandedPo(poId);
    if (!poLines[poId]) {
      const lines = await getPOLines(poId);
      setPoLines((prev) => ({ ...prev, [poId]: lines }));
    }
  }, [expandedPo, poLines]);

  const refreshPoLines = useCallback(async (poId: string) => {
    const lines = await getPOLines(poId);
    setPoLines((prev) => ({ ...prev, [poId]: lines }));
  }, []);

  const saveSupplier = useCallback(async () => {
    if (!sName.trim()) { store.toast('Supplier name needed'); return; }
    try {
      if (editingSup) {
        await updateSupplier(editingSup.id, { name: sName.trim(), phone: sPhone.trim(), gstin: sGstin.trim(), address: sAddress.trim() });
        store.toast('Supplier updated');
      } else {
        await createSupplier({ name: sName.trim(), phone: sPhone.trim(), gstin: sGstin.trim(), address: sAddress.trim() }, store.user?.name || 'Owner');
        store.toast('Supplier added');
      }
      store.bump();
      setSupOpen(false);
      setEditingSup(null);
      setSName(''); setSPhone(''); setSGstin(''); setSAddress('');
      await load();
    } catch (e:any) { store.toast(e?.message || 'Save failed'); }
  }, [sName, sPhone, sGstin, sAddress, editingSup, store, load]);

  const addLineFromItem = useCallback(async (item: any) => {
    setDraftLines((prev) => [...prev, {
      key: `${item.id}-${Date.now()}`, itemId: item.id, name: item.name, sku: item.sku,
      qty: '1', purchase: String(item.purchasePrice || ''), selling: String(item.sellingPrice || ''),
    }]);
  }, []);

  const addManualLine = useCallback(() => {
    setDraftLines((prev) => [...prev, {
      key: `manual-${Date.now()}`, itemId: '', name: '', sku: '', qty: '1', purchase: '', selling: '',
    }]);
  }, []);

  const createPo = useCallback(async () => {
    const valid = draftLines.filter((l) => l.name.trim() && parseQty(l.qty) > 0);
    if (!valid.length) { store.toast('Add at least one PO line with qty'); return; }
    const supplier = suppliers.find((s) => s.id === poSupplierId);
    setBusyKey('create-po');
    try {
      const po = await createPO(
        supplier?.id || '', supplier?.name || 'Local Purchase',
        valid.map((l) => ({
          itemId: l.itemId || undefined, name: l.name.trim(), sku: l.sku.trim(),
          qty: parseQty(l.qty), purchasePrice: parseMoney(l.purchase),
          sellingPrice: parseMoney(l.selling), gstRate: 18,
        })),
        '', store.user?.name || 'Owner',
      );
      store.bump();
      setDraftLines([]);
      store.toast(`${po.poNo} created — ${inr(po.total)}`);
      setExpandedPo(po.id);
      await load();
    } catch (e:any) {
      store.toast(e?.message || 'PO creation failed');
    } finally { setBusyKey(''); }
  }, [draftLines, suppliers, poSupplierId, store, load]);

  const receiveLine = useCallback(async (po: PurchaseOrder, line: POLine) => {
    const raw = receiveQty[line.id];
    const remaining = line.qtyOrdered - line.qtyReceived;
    const q = raw === undefined || raw === '' ? remaining : parseQty(raw);
    if (q <= 0) { store.toast('Enter qty to receive'); return; }
    setBusyKey(line.id);
    try {
      await receivePOLine(line.id, q, store.user?.name || 'Owner');
      store.bump();
      store.toast(`Received ${q} pcs of ${line.name}`);
      await refreshPoLines(po.id);
      await load();
    } catch (e:any) {
      Alert.alert('Receive failed', e?.message || 'Try again');
    } finally { setBusyKey(''); }
  }, [receiveQty, store, refreshPoLines, load]);

  const receiveAll = useCallback(async (po: PurchaseOrder) => {
    const lines = poLines[po.id] || [];
    setBusyKey(`all-${po.id}`);
    try {
      for (const l of lines) {
        const rem = l.qtyOrdered - l.qtyReceived;
        if (rem > 0) await receivePOLine(l.id, rem, store.user?.name || 'Owner');
      }
      store.bump();
      store.toast(`${po.poNo} fully received`);
      await refreshPoLines(po.id);
      await load();
    } catch (e:any) {
      store.toast(e?.message || 'Receive all failed');
    } finally { setBusyKey(''); }
  }, [poLines, store, refreshPoLines, load]);

  const scanAddLine = useCallback(() => {
    store.openScanner({
      title: 'Scan part onto PO',
      mode: 'single',
      defaultDirection: 'IN',
      onCode: async (code) => {
        const item = await getItemByCode(code).catch(() => null);
        store.closeScanner();
        if (item) {
          await addLineFromItem(item);
          store.toast(`${item.name} added to PO draft`);
        } else {
          Alert.alert('Unknown code', `${code} is not in inventory yet. Add it as a manual PO line with this SKU?`, [
            { text: 'Cancel', style: 'cancel' },
            { text: 'Add manual line', onPress: () => setDraftLines((prev) => [...prev, {
              key: `scan-${Date.now()}`, itemId: '', name: '', sku: code, qty: '1', purchase: '', selling: '',
            }]) },
          ]);
        }
      },
    });
  }, [store, addLineFromItem]);

  const scanReceive = useCallback((po: PurchaseOrder) => {
    store.openScanner({
      title: `Scan received part · ${po.poNo}`,
      mode: 'single',
      defaultDirection: 'IN',
      onCode: async (code) => {
        const lines = poLines[po.id] || [];
        const line = lines.find((l) => l.sku.toUpperCase() === code.toUpperCase());
        if (!line) throw new Error(`No PO line with SKU ${code} on ${po.poNo}`);
        const rem = line.qtyOrdered - line.qtyReceived;
        if (rem <= 0) throw new Error(`${line.name} is already fully received`);
        setReceiveQty((prev) => ({ ...prev, [line.id]: String(rem) }));
        store.closeScanner();
        store.toast(`${line.name}: qty set to ${rem} — tap Receive ✓ (GRN)`);
      },
    });
  }, [store, poLines]);

  const sendPoWhatsApp = useCallback(async (po: PurchaseOrder) => {
    const supplier = suppliers.find((s) => s.id === po.supplierId);
    const phone = (supplier?.phone || '').trim();
    if (!phone) {
      Alert.alert('Supplier mobile needed', 'Add the supplier WhatsApp/mobile number via Edit supplier, then resend the PO.');
      return;
    }
    const lines = poLines[po.id] || [];
    if (!lines.length) { store.toast('Open the PO first so its lines load, then resend.'); return; }
    const msg =
      `Namaste ${supplier?.name || 'ji'},
` +
      `Purchase Order ${po.poNo} from ${store.settings?.shopName || 'Hashmi'} · Total ${inr(po.total)}\n` +
      lines.map((l) => `• ${l.name} (${l.sku}) × ${l.qtyOrdered} @ ${inr(l.purchasePrice)}`).join('\n') +
      `\nPlease confirm dispatch. Goods received will be noted on this PO (GRN).`;
    const ok = await openWhatsApp(phone, msg);
    if (!ok) store.toast('Could not open WhatsApp — check the supplier number');
  }, [suppliers, poLines, store.settings]);

  const openPaySheet = useCallback(async (s: Supplier) => {
    setPaySupplier(s);
    setPayAmt(String(payables[s.id] || ''));
    setPayMode('UPI');
    setPayOpen(true);
    const hist = await listSupplierPayments(s.id).catch(() => []);
    setPayHistory(hist);
  }, [payables]);

  const doPaySupplier = useCallback(async () => {
    if (!paySupplier) return;
    const amt = parseMoney(payAmt);
    if (!(amt > 0)) { store.toast('Enter an amount greater than 0'); return; }
    try {
      await recordSupplierPayment(paySupplier.id, amt, payMode, 'Supplier payment', store.user?.name || 'Owner');
      store.bump();
      setPayOpen(false);
      store.toast(`Paid ${inr(amt)} to ${paySupplier.name} ✓`);
      await load();
    } catch (e:any) {
      Alert.alert('Payment not recorded', e?.message || 'Try again');
    }
  }, [paySupplier, payAmt, payMode, store, load]);

  const scanPo = useCallback(() => {
    store.openScanner({
      title: 'Scan PO / part code',
      mode: 'single',
      defaultDirection: 'IN',
      onCode: async (code) => {
        const up = code.toUpperCase();
        const match = pos.find((p) => p.poNo.toUpperCase() === up);
        store.closeScanner();
        if (match) {
          setExpandedPo(match.id);
          await togglePo(match.id === expandedPo ? '' : match.id);
          if (!poLines[match.id]) {
            const lines = await getPOLines(match.id);
            setPoLines((prev) => ({ ...prev, [match.id]: lines }));
          }
          store.toast(`${match.poNo} opened — receive its lines below`);
        } else {
          store.toast('No PO matches that code. Open a PO to receive.');
        }
      },
    });
  }, [store, pos, poLines, expandedPo, togglePo]);

  const pendingBySupplier = useMemo(() => {
    const map = new Map<string, number>();
    for (const p of pos) if (p.status === 'Open' || p.status === 'Partially Received') {
      map.set(p.supplierId, (map.get(p.supplierId) || 0) + 1);
    }
    return map;
  }, [pos]);

  const openCount = pos.filter((p) => p.status === 'Open' || p.status === 'Partially Received').length;

  return (
    <ScrollView keyboardShouldPersistTaps="handled" style={{ flex: 1, backgroundColor: COLORS.bg }} contentContainerStyle={{ paddingTop: insets.top + 4, paddingBottom: 120 }}>
      <ScreenHeader
        title="Suppliers & PO"
        subtitle={`${suppliers.length} supplier(s) · ${openCount} open PO(s)`}
        onBack={store.goBack}
        badge={<Sticker text={`${openCount} OPEN`} variant="purple" />}
        right={
          <Pressable onPress={scanPo} style={{
            minHeight: 44, paddingHorizontal: 12, borderRadius: 11, borderWidth: 3, borderColor: COLORS.black,
            backgroundColor: COLORS.lime, alignItems: 'center', justifyContent: 'center',
            shadowColor: COLORS.black, shadowOffset: { width: 3, height: 3 }, shadowOpacity: 1, shadowRadius: 0, elevation: 2,
          }}>
            <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.black }}>⌗ PO</Text>
          </Pressable>
        }
      />

      <View style={{ paddingHorizontal: 16, gap: 14 }}>
        {/* Supplier invoice OCR entry */}
        <Pressable onPress={() => store.navigate('SupplierOcr', {})}>
          <View style={{
            backgroundColor: COLORS.purple, borderWidth: 3, borderColor: COLORS.black, borderRadius: 16, padding: 14,
            shadowColor: COLORS.black, shadowOffset: { width: 4, height: 4 }, shadowOpacity: 1, shadowRadius: 0, elevation: 3,
          }}>
            <Text style={{ fontFamily: F.black, fontSize: 17, color: COLORS.white }}>📄 Supplier invoice → OCR → stock in</Text>
            <Text style={{ fontFamily: F.bodyBold, fontSize: 12, color: COLORS.white }}>
              Photograph the supplier bill (or pick a gallery photo) — lines are read, reviewed and stocked in with one tap. Manual entry works offline.
            </Text>
          </View>
        </Pressable>

        {/* Suppliers */}
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
          <Text style={{ fontFamily: F.black, fontSize: 16, color: COLORS.black }}>SUPPLIERS</Text>
          <NBButton title="＋ Supplier" onPress={() => { setEditingSup(null); setSName(''); setSPhone(''); setSGstin(''); setSAddress(''); setSupOpen(true); }} style={{ paddingVertical: 9, minHeight: 44 }} />
        </View>
        {!loaded ? (
          <View style={{ gap: 10 }}><Skeleton height={120} /><Skeleton height={120} /></View>
        ) : suppliers.length === 0 ? (
          <EmptyState
            stickerText="0 SUPPLIERS" art="generic"
            title="No suppliers yet"
            message="Add the wholesalers you buy from. POs can also be booked as “Local Purchase” without one."
          />
        ) : suppliers.map((s) => (
          <NBCard key={s.id} style={{ padding: 12 }}>
            <View style={{ flexDirection: 'row', gap: 10, alignItems: 'flex-start' }}>
              <View style={{ flex: 1 }}>
                <Text style={{ fontFamily: F.bodyBlack, fontSize: 15, color: COLORS.black }}>{s.name}</Text>
                <Text style={{ fontFamily: F.body, fontSize: 12, color: COLORS.muted }}>
                  {s.phone || 'no phone'}{s.gstin ? ` · GSTIN ${s.gstin}` : ''}
                </Text>
                {s.address ? <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>{s.address}</Text> : null}
                <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: (payables[s.id] || 0) > 0.001 ? COLORS.red : COLORS.black, marginTop: 2 }}>
                  {(payables[s.id] || 0) > 0.001 ? `Payable ${inr(payables[s.id])} (received goods − paid)` : 'Nothing payable — all clear ✓'}
                </Text>
              </View>
              {(pendingBySupplier.get(s.id) || 0) > 0 ? (
                <Sticker text={`${pendingBySupplier.get(s.id)} PO OPEN`} variant="purple" />
              ) : null}
            </View>
            <View style={{ flexDirection: 'row', gap: 8, marginTop: 8 }}>
              <NBButton title="Edit" variant="white" onPress={() => { setEditingSup(s); setSName(s.name); setSPhone(s.phone); setSGstin(s.gstin); setSAddress(s.address); setSupOpen(true); }} style={{ flex: 1, paddingVertical: 9, minHeight: 42 }} />
              <NBButton title="New PO" variant="lime" onPress={() => setPoSupplierId(s.id)} style={{ flex: 1, paddingVertical: 9, minHeight: 42 }} />
              <NBButton title="Delete" variant="black" onPress={() => {
                Alert.alert('Delete supplier?', s.name, [
                  { text: 'Cancel', style: 'cancel' },
                  { text: 'Delete', style: 'destructive', onPress: () => void (async () => { await deleteSupplier(s.id); store.bump(); await load(); })() },
                ]);
              }} style={{ flex: 1, paddingVertical: 9, minHeight: 42 }} />
            </View>
            <View style={{ flexDirection: 'row', gap: 8, marginTop: 8 }}>
              <NBButton title={`💰 Pay ${inr(payables[s.id] || 0)}`} variant={(payables[s.id] || 0) > 0.001 ? 'lime' : 'white'} onPress={() => void openPaySheet(s)} style={{ flex: 1, paddingVertical: 9, minHeight: 42 }} />
              <NBButton title="💬 WhatsApp" variant="white" onPress={async () => {
                const phone = (s.phone || '').trim();
                if (!phone) { Alert.alert('Mobile needed', "Add this supplier's WhatsApp/mobile number via Edit."); return; }
                const due = payables[s.id] || 0;
                const msg = `Namaste ${s.name},\nAccount with ${store.settings?.shopName || 'Hashmi'}: ${due > 0.001 ? `payable ${inr(due)} for goods received.` : 'nothing payable — all clear ✓'}\nPlease share your latest statement if anything differs.`;
                const ok = await openWhatsApp(phone, msg);
                if (!ok) store.toast('Could not open WhatsApp — check the number');
              }} style={{ flex: 1, paddingVertical: 9, minHeight: 42 }} />
            </View>
          </NBCard>
        ))}

        {/* Create PO */}
        <View>
          <Text style={{ fontFamily: F.black, fontSize: 16, color: COLORS.black }}>NEW PURCHASE ORDER</Text>
          <NBCard style={{ marginTop: 8, gap: 10 }}>
            <Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.black }}>SUPPLIER FOR THIS PO</Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
              <Chip label="Local Purchase" selected={poSupplierId === ''} onPress={() => setPoSupplierId('')} small />
              {suppliers.map((s) => (
                <Chip key={s.id} label={s.name} selected={poSupplierId === s.id} onPress={() => setPoSupplierId(s.id)} small />
              ))}
            </View>
            <NBInput
              label="Find part to add"
              value={itemSearch}
              onChangeText={async (v) => { setItemSearch(v); setItemResults(v.trim() ? await searchItemsSimple(v, 12) : []); }}
              placeholder="Search stock to pull onto the PO…"
            />
            {itemResults.map((it: any) => (
              <Pressable key={it.id} onPress={() => { void addLineFromItem(it); setItemSearch(''); setItemResults([]); }}>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', borderWidth: 2.5, borderColor: COLORS.black, borderRadius: 11, backgroundColor: COLORS.white, padding: 9 }}>
                  <Text style={{ flex: 1, fontFamily: F.bodyBold, fontSize: 13, color: COLORS.black }} numberOfLines={1}>{it.name} · {it.sku}</Text>
                  <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.purple }}>＋ ADD</Text>
                </View>
              </Pressable>
            ))}
            {draftLines.map((l) => (
              <View key={l.key} style={{ borderWidth: 2.5, borderColor: COLORS.black, borderRadius: 12, backgroundColor: COLORS.white, padding: 10, gap: 8 }}>
                <View style={{ flexDirection: 'row', gap: 8 }}>
                  <View style={{ flex: 2 }}><NBInput label="Part name" value={l.name} onChangeText={(v) => setDraftLines((p) => p.map((x) => x.key === l.key ? { ...x, name: v } : x))} /></View>
                  <View style={{ flex: 1 }}><NBInput label="SKU" value={l.sku} onChangeText={(v) => setDraftLines((p) => p.map((x) => x.key === l.key ? { ...x, sku: v } : x))} /></View>
                </View>
                <View style={{ flexDirection: 'row', gap: 8 }}>
                  <View style={{ flex: 1 }}><NBInput label="Qty" value={l.qty} onChangeText={(v) => setDraftLines((p) => p.map((x) => x.key === l.key ? { ...x, qty: v } : x))} keyboardType="number-pad" /></View>
                  <View style={{ flex: 1 }}><NBInput label="Purchase ₹" value={l.purchase} onChangeText={(v) => setDraftLines((p) => p.map((x) => x.key === l.key ? { ...x, purchase: v } : x))} keyboardType="decimal-pad" /></View>
                  <View style={{ flex: 1 }}><NBInput label="Selling ₹" value={l.selling} onChangeText={(v) => setDraftLines((p) => p.map((x) => x.key === l.key ? { ...x, selling: v } : x))} keyboardType="decimal-pad" /></View>
                  <Pressable onPress={() => setDraftLines((p) => p.filter((x) => x.key !== l.key))} style={{
                    width: 44, height: 44, borderRadius: 11, borderWidth: 2.5, borderColor: COLORS.black,
                    backgroundColor: COLORS.red, alignItems: 'center', justifyContent: 'center', alignSelf: 'flex-end',
                  }}>
                    <Text style={{ fontFamily: F.black, color: COLORS.white }}>✕</Text>
                  </Pressable>
                </View>
              </View>
            ))}
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <NBButton title="＋ Manual line" variant="white" onPress={addManualLine} style={{ flex: 1 }} />
              <NBButton title="⌗ Scan part" variant="black" onPress={scanAddLine} style={{ flex: 1 }} />
              <NBButton title="Create PO ✓" loading={busyKey === 'create-po'} disabled={!draftLines.length} onPress={() => void createPo()} style={{ flex: 1 }} />
            </View>
          </NBCard>
        </View>

        {/* PO list */}
        <View>
          <Text style={{ fontFamily: F.black, fontSize: 16, color: COLORS.black }}>PURCHASE ORDERS</Text>
          {!loaded ? null : pos.length === 0 ? (
            <EmptyState
              stickerText="REORDER FAST" art="generic"
              title="No purchase orders yet"
              message="Low-stock reorder and the form above create PO-#### orders. Receiving a PO stocks the parts in automatically."
            />
          ) : pos.map((po) => {
            const lines = poLines[po.id] || [];
            const open = expandedPo === po.id;
            return (
              <View key={po.id} style={{ marginTop: 10 }}>
                <Pressable onPress={() => void togglePo(po.id)}>
                  <NBCard style={{ padding: 12, backgroundColor: open ? COLORS.lime : COLORS.white }}>
                    <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                      <Text style={{ fontFamily: F.black, fontSize: 16, color: COLORS.black }}>{po.poNo}</Text>
                      <Sticker
                        text={po.status.toUpperCase()}
                        variant={po.status === 'Received' ? 'lime' : po.status === 'Cancelled' ? 'black' : 'purple'}
                      />
                    </View>
                    <Text style={{ fontFamily: F.bodyBold, fontSize: 13, color: COLORS.black, marginTop: 3 }}>
                      {po.supplierName} · {inr(po.total)}
                    </Text>
                    <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>
                      Tap to {open ? 'close' : 'open & receive'} · created {new Date(po.createdAt).toLocaleDateString('en-IN')}
                    </Text>
                  </NBCard>
                </Pressable>
                {open ? (
                  <NBCard style={{ marginTop: 8, gap: 8 }}>
                    {lines.length === 0 ? (
                      <View style={{ gap: 8 }}><Skeleton height={110} /><Skeleton height={110} /></View>
                    ) : lines.map((l) => {
                      const remaining = l.qtyOrdered - l.qtyReceived;
                      return (
                        <View key={l.id} style={{ borderWidth: 2.5, borderColor: COLORS.black, borderRadius: 12, backgroundColor: COLORS.white, padding: 10, gap: 8 }}>
                          <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 8 }}>
                            <Text style={{ flex: 1, fontFamily: F.bodyBlack, fontSize: 14, color: COLORS.black }} numberOfLines={1}>{l.name}</Text>
                            <Sticker text={`${l.qtyReceived}/${l.qtyOrdered} IN`} variant={remaining === 0 ? 'lime' : 'purple'} />
                          </View>
                          <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>
                            {l.sku} · purchase {inr(l.purchasePrice)} · pending {remaining} pcs
                          </Text>
                          {remaining > 0 && po.status !== 'Cancelled' ? (
                            <View style={{ flexDirection: 'row', gap: 8, alignItems: 'flex-end' }}>
                              <View style={{ flex: 1 }}>
                                <NBInput label="Receive qty" value={receiveQty[l.id] ?? ''} onChangeText={(v) => setReceiveQty((p) => ({ ...p, [l.id]: v }))} placeholder={String(remaining)} keyboardType="number-pad" />
                              </View>
                              <NBButton title="Receive ✓" loading={busyKey === l.id} onPress={() => void receiveLine(po, l)} style={{ paddingVertical: 10 }} />
                            </View>
                          ) : (
                            <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.black }}>
                              {remaining === 0 ? 'Fully received ✓' : 'PO cancelled'}
                            </Text>
                          )}
                        </View>
                      );
                    })}
                    <View style={{ flexDirection: 'row', gap: 8 }}>
                      <NBButton title="💬 WhatsApp PO" variant="white" onPress={() => void sendPoWhatsApp(po)} style={{ flex: 1, paddingVertical: 9, minHeight: 42 }} />
                      {po.status !== 'Received' && po.status !== 'Cancelled' ? (
                        <NBButton title="⌗ Scan received" variant="black" onPress={() => scanReceive(po)} style={{ flex: 1, paddingVertical: 9, minHeight: 42 }} />
                      ) : null}
                    </View>
                    <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>
                      GRN: receiving a line stocks the part in and adds its value to the supplier payable. Count the physical stock first (cycle count) — receive only what actually arrived.
                    </Text>
                    {po.status !== 'Received' && po.status !== 'Cancelled' ? (
                      <View style={{ flexDirection: 'row', gap: 8 }}>
                        <NBButton title="Receive all (GRN) ✓" loading={busyKey === `all-${po.id}`} onPress={() => void receiveAll(po)} style={{ flex: 1 }} />
                        <NBButton title="Cancel PO" variant="black" onPress={() => {
                          Alert.alert('Cancel PO?', po.poNo, [
                            { text: 'Keep', style: 'cancel' },
                            { text: 'Cancel PO', style: 'destructive', onPress: () => void (async () => { await cancelPO(po.id); store.bump(); await load(); })() },
                          ]);
                        }} style={{ flex: 1 }} />
                      </View>
                    ) : null}
                  </NBCard>
                ) : null}
              </View>
            );
          })}
        </View>
      </View>

      {/* Supplier modal */}
      <ModalSheet visible={supOpen} onClose={() => setSupOpen(false)} title={editingSup ? 'Edit supplier' : 'Add supplier'}>
        <View style={{ gap: 10 }}>
          <NBInput label="Supplier name *" value={sName} onChangeText={setSName} placeholder="e.g. Auto Parts Distributors" />
          <NBInput label="Phone / WhatsApp" value={sPhone} onChangeText={setSPhone} placeholder="10-digit mobile" keyboardType="phone-pad" />
          <NBInput label="GSTIN" value={sGstin} onChangeText={setSGstin} placeholder="22AAAAA0000A1Z5" autoCapitalize="characters" />
          <NBInput label="Address" value={sAddress} onChangeText={setSAddress} placeholder="Market / city" />
          <NBButton title="Save supplier ✓" onPress={() => void saveSupplier()} />
          <NBButton title="Cancel" variant="white" onPress={() => setSupOpen(false)} />
        </View>
      </ModalSheet>

      {/* Supplier payment sheet */}
      <ModalSheet visible={payOpen} onClose={() => setPayOpen(false)} title={paySupplier ? `Pay ${paySupplier.name}` : 'Supplier payment'}>
        <View style={{ gap: 10 }}>
          {paySupplier ? (
            <Text style={{ fontFamily: F.bodyBold, fontSize: 13, color: COLORS.black }}>
              Payable now: <Text style={{ color: COLORS.red }}>{inr(payables[paySupplier.id] || 0)}</Text> (received PO value + supplier bills − paid)
            </Text>
          ) : null}
          <NBInput label="Amount ₹" value={payAmt} onChangeText={setPayAmt} placeholder="0" keyboardType="decimal-pad" />
          <Segmented
            options={[
              { value: 'Cash', label: 'Cash' },
              { value: 'UPI', label: 'UPI' },
              { value: 'Card', label: 'Card' },
              { value: 'Bank', label: 'Bank' },
            ]}
            value={payMode}
            onChange={setPayMode}
          />
          <NBButton title="Record payment ✓" onPress={() => void doPaySupplier()} />
          <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.black }}>RECENT PAYMENTS</Text>
          {payHistory.length === 0 ? (
            <Text style={{ fontFamily: F.body, fontSize: 12, color: COLORS.muted }}>No payments recorded for this supplier yet.</Text>
          ) : payHistory.slice(0, 8).map((p) => (
            <View key={p.id} style={{ flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 4, borderBottomWidth: 1.5, borderBottomColor: COLORS.borderSoft }}>
              <Text style={{ fontFamily: F.bodyBold, fontSize: 12, color: COLORS.black }}>{dateFmt(p.createdAt)} · {p.mode}</Text>
              <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.black }}>{inr(p.amount)}</Text>
            </View>
          ))}
          <NBButton title="Close" variant="white" onPress={() => setPayOpen(false)} />
        </View>
      </ModalSheet>
    </ScrollView>
  );
}
